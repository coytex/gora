import { z } from "zod"
import { TRPCError } from "@trpc/server"
import { router, publicProcedure } from "../index"
import { getPluginCatalogService } from "../../plugin-catalog"
import { CatalogError } from "../../plugin-catalog/installer"
import { readPluginHooksDetailed } from "../../gora-plugins/hooks/config"
import { getMcpRegistry } from "../../gora-plugins/singletons"
import { getVariableStore, VARIABLE_NAME } from "../../gora-plugins/variables"
import { tm } from "../../i18n"
import * as fs from "fs/promises"
import * as path from "path"
import { safeMatter as matter } from "../../safe-matter"
import { resolveDirentType } from "../../fs/dirent"
import {
  discoverInstalledPlugins,
  getPluginComponentPaths,
  discoverPluginMcpServers,
  clearPluginCache,
} from "../../plugins"
import { getEnabledPlugins } from "./claude-settings"
import { pluginsExtProcedures } from "./plugins-ext"

interface PluginComponent {
  name: string
  description?: string
}

interface PluginWithComponents {
  name: string
  version: string
  description?: string
  path: string
  source: string // e.g., "ccsetup:ccsetup"
  marketplace: string
  category?: string
  homepage?: string
  tags?: string[]
  isDisabled: boolean
  components: {
    commands: PluginComponent[]
    skills: PluginComponent[]
    agents: PluginComponent[]
    mcpServers: string[]
    /** Hook commands the plugin declares (Gora's own runner fires them in front of every engine). */
    hooks: number
    /** Hooks Gora cannot run (a matcher outside the subset it runs safely). */
    hooksSkipped: number
  }
  /** Settings the plugin's MCP servers need: names, and whether the owner has set them (never the values). */
  variables: Array<{ name: string; set: boolean }>
}

/**
 * Validate entry name for security (prevent path traversal)
 */
function isValidEntryName(name: string): boolean {
  return !name.includes("..") && !name.includes("/") && !name.includes("\\")
}

/**
 * Scan commands directory and return component info
 */
async function scanPluginCommands(dir: string): Promise<PluginComponent[]> {
  const components: PluginComponent[] = []

  try {
    await fs.access(dir)
  } catch {
    return components
  }

  try {
    const entries = await fs.readdir(dir, { withFileTypes: true })

    for (const entry of entries) {
      if (!isValidEntryName(entry.name)) continue

      const fullPath = path.join(dir, entry.name)
      const { isDirectory, isFile } = await resolveDirentType(dir, entry)

      if (isDirectory) {
        // Recursively scan nested directories for namespaced commands
        const nested = await scanPluginCommands(fullPath)
        components.push(...nested)
      } else if (isFile && entry.name.endsWith(".md")) {
        try {
          const content = await fs.readFile(fullPath, "utf-8")
          const { data } = matter(content)
          const baseName = entry.name.replace(/\.md$/, "")
          components.push({
            name: typeof data.name === "string" ? data.name : baseName,
            description:
              typeof data.description === "string" ? data.description : undefined,
          })
        } catch {
          // Skip files that can't be read
        }
      }
    }
  } catch {
    // Directory read failed
  }

  return components
}

/**
 * Scan skills directory and return component info
 */
async function scanPluginSkills(dir: string): Promise<PluginComponent[]> {
  const components: PluginComponent[] = []

  try {
    await fs.access(dir)
  } catch {
    return components
  }

  try {
    const entries = await fs.readdir(dir, { withFileTypes: true })

    for (const entry of entries) {
      if (!isValidEntryName(entry.name)) continue

      const { isDirectory } = await resolveDirentType(dir, entry)
      if (!isDirectory) continue

      const skillMdPath = path.join(dir, entry.name, "SKILL.md")
      try {
        const content = await fs.readFile(skillMdPath, "utf-8")
        const { data } = matter(content)
        components.push({
          name: typeof data.name === "string" ? data.name : entry.name,
          description:
            typeof data.description === "string" ? data.description : undefined,
        })
      } catch {
        // Skill directory doesn't have SKILL.md - skip
      }
    }
  } catch {
    // Directory read failed
  }

  return components
}

/**
 * Scan agents directory and return component info
 */
async function scanPluginAgents(dir: string): Promise<PluginComponent[]> {
  const components: PluginComponent[] = []

  try {
    await fs.access(dir)
  } catch {
    return components
  }

  try {
    const entries = await fs.readdir(dir, { withFileTypes: true })

    for (const entry of entries) {
      if (!entry.name.endsWith(".md") || !isValidEntryName(entry.name)) continue

      const { isFile } = await resolveDirentType(dir, entry)
      if (!isFile) continue

      const fullPath = path.join(dir, entry.name)
      try {
        const content = await fs.readFile(fullPath, "utf-8")
        const { data } = matter(content)
        const baseName = entry.name.replace(/\.md$/, "")
        components.push({
          name: typeof data.name === "string" ? data.name : baseName,
          description:
            typeof data.description === "string" ? data.description : undefined,
        })
      } catch {
        // Skip files that can't be read
      }
    }
  } catch {
    // Directory read failed
  }

  return components
}

/** A catalog failure reaches the tab as a plain message (a refused entry or the network), never as raw CLI output with paths. */
async function guardedCatalog<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action()
  } catch (error) {
    const code = error instanceof CatalogError ? error.code : "failed"
    throw new TRPCError({ code: "BAD_REQUEST", message: tm(`srvMisc.pluginCatalog.error.${code === "cli-missing" ? "cliMissing" : code}`) })
  }
}

/** Owner-only, like the secrets vault itself: an agent token never sets or clears a plugin's variable. */
const ownerProcedure = publicProcedure.use(({ ctx, next }) => {
  if (ctx.identity.kind === "agent") throw new TRPCError({ code: "FORBIDDEN", message: tm("srvMisc.pluginVariables.ownerOnly") })
  return next()
})

async function assertDeclared(source: string, name: string): Promise<void> {
  const servers = await getMcpRegistry().list()
  if (!servers.some((server) => server.owner === source && server.variables?.includes(name))) throw new TRPCError({ code: "BAD_REQUEST", message: tm("srvMisc.pluginVariables.unknown") })
}

export const pluginsRouter = router({
  // «Плагины» from a URL or an archive, and the sign-in of their servers (plugins-ext.ts).
  ...pluginsExtProcedures,
  /**
   * List all installed plugins with their components and disabled status
   */
  list: publicProcedure.query(async (): Promise<PluginWithComponents[]> => {
    const [installedPlugins, enabledPlugins, mcpConfigs] = await Promise.all([
      discoverInstalledPlugins(),
      getEnabledPlugins(),
      discoverPluginMcpServers(),
    ])

    // Build a map of plugin source -> MCP server names
    const pluginMcpMap = new Map<string, string[]>()
    for (const config of mcpConfigs) {
      pluginMcpMap.set(config.pluginSource, Object.keys(config.mcpServers))
    }

    // Scan components for each plugin in parallel
    const registry = await getMcpRegistry().list().catch(() => [])
    const pluginsWithComponents = await Promise.all(
      installedPlugins.map(async (plugin) => {
        const paths = getPluginComponentPaths(plugin)

        const [commands, skills, agents] = await Promise.all([
          scanPluginCommands(paths.commands),
          scanPluginSkills(paths.skills),
          scanPluginAgents(paths.agents),
        ])

        return {
          name: plugin.name,
          version: plugin.version,
          description: plugin.description,
          path: plugin.path,
          source: plugin.source,
          marketplace: plugin.marketplace,
          category: plugin.category,
          homepage: plugin.homepage,
          tags: plugin.tags,
          variables: (() => {
            const needed = [...new Set(registry.filter((server) => server.owner === plugin.source).flatMap((server) => server.variables ?? []))].sort()
            let set: string[] = []
            try { set = needed.length ? getVariableStore().names(plugin.source) : [] } catch { /* the vault is not available: nothing is set */ }
            return needed.map((name) => ({ name, set: set.includes(name) }))
          })(),
          isDisabled: !enabledPlugins.includes(plugin.source),
          components: {
            commands,
            skills,
            agents,
            mcpServers: pluginMcpMap.get(plugin.source) || [],
            ...(await (async () => { const hooked = await readPluginHooksDetailed(plugin.path, plugin.source).catch(() => ({ defs: [], skipped: 0 })); return { hooks: hooked.defs.length, hooksSkipped: hooked.skipped } })()),
          },
        }
      })
    )

    return pluginsWithComponents
  }),

  /**
   * The plugin catalog (src/shared/plugin-catalog.ts): every entry with the
   * engines it installs for. Static between refreshes; the install state is
   * `catalogStatus`, which the tab polls while something is installing.
   */
  catalog: publicProcedure.query(async () => {
    const view = await getPluginCatalogService().list()
    return {
      generatedAt: view.generatedAt,
      marketplaceCommit: view.marketplaceCommit,
      items: view.items.map(({ entry }) => ({ entry })),
    }
  }),

  /** Install state of every catalog entry (absent, installed, outdated, conflict, installing, removing, error) with what it brings. */
  catalogStatus: publicProcedure.query(async () => {
    const view = await getPluginCatalogService().list()
    const status: Record<string, { state: string; contents?: NonNullable<typeof view.items[number]["contents"]>; missingVariables?: string[]; error?: { code: string; detail: string } }> = {}
    for (const item of view.items) status[item.entry.id] = { state: item.state, ...(item.contents ? { contents: item.contents } : {}), ...(item.missingVariables ? { missingVariables: item.missingVariables } : {}), ...(item.error ? { error: item.error } : {}) }
    return status
  }),

  /** One-click install of a catalog entry for every engine it supports. Starts in the background; owner only. */
  catalogInstall: ownerProcedure
    .input(z.object({ id: z.string().min(1).max(100) }).strict())
    .mutation(async ({ input }) => {
      await guardedCatalog(() => getPluginCatalogService().install(input.id))
      return { started: true }
    }),

  /** Removes what an entry's recipes installed. Owner only. */
  catalogRemove: ownerProcedure
    .input(z.object({ id: z.string().min(1).max(100) }).strict())
    .mutation(async ({ input }) => {
      await guardedCatalog(() => getPluginCatalogService().remove(input.id))
      return { started: true }
    }),

  /** «Обновить каталог»: reads the official marketplace again through the pinned CLI. Owner only. */
  catalogRefresh: ownerProcedure.mutation(async () => {
    const view = await guardedCatalog(() => getPluginCatalogService().refresh())
    return { generatedAt: view.generatedAt, count: view.items.length }
  }),

  /**
   * Gives one variable of an installed plugin its value (stored in the secrets vault under the plugin's name; write-only: no
   * procedure returns it). Only a variable the plugin's own MCP servers declare can be set. Owner only.
   */
  setVariable: ownerProcedure
    .input(z.object({ source: z.string().min(3).max(200), name: z.string().regex(VARIABLE_NAME), value: z.string().min(1).max(20_000) }).strict())
    .mutation(async ({ input }) => {
      await assertDeclared(input.source, input.name)
      try { getVariableStore().set(input.source, input.name, input.value) } catch { throw new TRPCError({ code: "BAD_REQUEST", message: tm("srvMisc.pluginVariables.failed") }) }
      return { ok: true }
    }),

  /** Removes the value of one variable. Owner only. */
  clearVariable: ownerProcedure
    .input(z.object({ source: z.string().min(3).max(200), name: z.string().regex(VARIABLE_NAME) }).strict())
    .mutation(async ({ input }) => {
      await assertDeclared(input.source, input.name)
      try { getVariableStore().remove(input.source, input.name) } catch { throw new TRPCError({ code: "BAD_REQUEST", message: tm("srvMisc.pluginVariables.failed") }) }
      return { ok: true }
    }),

  /**
   * Clear plugin cache (forces re-scan on next list)
   */
  clearCache: publicProcedure.mutation(async () => {
    clearPluginCache()
    return { success: true }
  }),
})
