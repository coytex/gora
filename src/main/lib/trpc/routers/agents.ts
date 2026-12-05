import { z } from "zod"
import { router, publicProcedure } from "../index"
import * as fs from "fs/promises"
import * as path from "path"
import * as os from "os"
import {
  parseAgentMd,
  generateAgentMd,
  scanAgentsDirectory,
  VALID_AGENT_MODELS,
  BUILTIN_SUBAGENTS,
  projectAgentDirs,
  userAgentDirs,
  type FileAgent,
  type ParsedAgent,
} from "./agent-utils"
import { discoverInstalledPlugins, getPluginComponentPaths } from "../../plugins"
import { getEnabledPlugins } from "./claude-settings"
import { claudeHomePath } from "../../claude-home"
import { assertDevicePath, deviceScopeOf } from "../../device-file-scope"
import { assertDeviceConfigPath } from "../../device-config-scope"
import { deviceRoleForbidden } from "../device-access"
import type { Context } from "../index"

type ScopeContext = Pick<Context, "identity" | "devicePermissions" | "deviceRoleValue">

/** Role file scope of an agent file a device changes (user-level agents: device-config-scope.ts). */
function assertAgentWritePath(ctx: ScopeContext, absolutePath: string): void {
  assertDeviceConfigPath(ctx, absolutePath, { userDirs: [claudeHomePath("agents")], access: "write" })
}

// Shared procedure for listing agents (filesystem + built-ins, deduped by name
// with project > user > plugin > builtin precedence).
const listAgentsProcedure = publicProcedure
  .input(
    z
      .object({
        cwd: z.string().optional(),
      })
      .optional(),
  )
  .query(async ({ ctx, input }) => {
    if (input?.cwd) assertDevicePath(ctx, input.cwd)
    const dirScans: Promise<FileAgent[]>[] = []

    // Project agents — all three dirs (.cursor/.claude/.codex), precedence by order
    if (input?.cwd) {
      for (const { dir } of projectAgentDirs(input.cwd)) {
        dirScans.push(scanAgentsDirectory(dir, "project", input.cwd))
      }
    }
    // User agents
    for (const { dir } of userAgentDirs()) {
      dirScans.push(scanAgentsDirectory(dir, "user"))
    }

    // Plugin agents
    const [enabledPluginSources, installedPlugins] = await Promise.all([
      getEnabledPlugins(),
      discoverInstalledPlugins(),
    ])
    const enabledPlugins = installedPlugins.filter(
      (p) => enabledPluginSources.includes(p.source),
    )
    const pluginAgentsPromises = enabledPlugins.map(async (plugin) => {
      const paths = getPluginComponentPaths(plugin)
      try {
        const agents = await scanAgentsDirectory(paths.agents, "plugin")
        return agents.map((agent) => ({ ...agent, pluginName: plugin.source }))
      } catch {
        return []
      }
    })

    const [projectAndUserArrays, ...pluginAgentsArrays] = await Promise.all([
      Promise.all(dirScans),
      ...pluginAgentsPromises,
    ])
    const fileAgents = projectAndUserArrays.flat()
    const pluginAgents = pluginAgentsArrays.flat()

    // Merge with precedence: project > user > plugin > builtin. First occurrence wins.
    const byName = new Map<string, FileAgent & { builtin?: boolean }>()
    for (const agent of [...fileAgents, ...pluginAgents]) {
      if (!byName.has(agent.name)) byName.set(agent.name, agent)
    }
    for (const builtin of BUILTIN_SUBAGENTS) {
      if (!byName.has(builtin.name)) {
        byName.set(builtin.name, {
          ...builtin,
          builtin: true,
          source: "user",
          path: `(built-in) ${builtin.name}`,
        })
      }
    }

    // Project first, then user, then plugin, then builtin
    const order = { project: 0, user: 1, plugin: 2 } as const
    return Array.from(byName.values()).sort((a, b) => {
      const aBuiltin = a.builtin ? 1 : 0
      const bBuiltin = b.builtin ? 1 : 0
      if (aBuiltin !== bBuiltin) return aBuiltin - bBuiltin
      return (order[a.source] ?? 2) - (order[b.source] ?? 2)
    })
  })

export const agentsRouter = router({
  /**
   * List all agents from filesystem
   * - User agents: ~/.claude/agents/
   * - Project agents: .claude/agents/ (relative to cwd)
   */
  list: listAgentsProcedure,

  /**
   * Alias for list - used by @ mention
   */
  listEnabled: listAgentsProcedure,

  /**
   * Get single agent by name
   */
  get: publicProcedure
    .input(z.object({ name: z.string(), cwd: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      if (input.cwd) assertDevicePath(ctx, input.cwd)
      // The name is joined into a path: a confined device names an agent, never a path.
      const scope = deviceScopeOf(ctx)
      if (scope && /[\\/\0]|\.\./.test(input.name)) {
        throw deviceRoleForbidden(ctx.deviceRoleValue ?? { preset: "custom" }, "path", "files", scope)
      }
      const locations = [
        ...(input.cwd ? projectAgentDirs(input.cwd) : []),
        ...userAgentDirs(),
      ]

      for (const { dir, source } of locations) {
        const agentPath = path.join(dir, `${input.name}.md`)
        try {
          const content = await fs.readFile(agentPath, "utf-8")
          const parsed = parseAgentMd(content, `${input.name}.md`)
          return {
            ...parsed,
            source,
            path: agentPath,
          }
        } catch {
          continue
        }
      }

      // Built-in subagent
      if (BUILTIN_SUBAGENTS.some((a) => a.name === input.name)) {
        const builtin = BUILTIN_SUBAGENTS.find((a) => a.name === input.name)!
        return { ...builtin, source: "user", path: `(built-in) ${input.name}` }
      }

      // Search in plugin directories
      const [enabledPluginSources, installedPlugins] = await Promise.all([
        getEnabledPlugins(),
        discoverInstalledPlugins(),
      ])
      const enabledPlugins = installedPlugins.filter(
        (p) => enabledPluginSources.includes(p.source),
      )
      for (const plugin of enabledPlugins) {
        const paths = getPluginComponentPaths(plugin)
        const agentPath = path.join(paths.agents, `${input.name}.md`)
        try {
          const content = await fs.readFile(agentPath, "utf-8")
          const parsed = parseAgentMd(content, `${input.name}.md`)
          return {
            ...parsed,
            source: "plugin" as const,
            pluginName: plugin.source,
            path: agentPath,
          }
        } catch {
          continue
        }
      }
      return null
    }),

  /**
   * Create a new agent
   */
  create: publicProcedure
    .input(
      z.object({
        name: z.string(),
        description: z.string(),
        prompt: z.string(),
        tools: z.array(z.string()).optional(),
        disallowedTools: z.array(z.string()).optional(),
        model: z.enum(VALID_AGENT_MODELS).optional(),
        source: z.enum(["user", "project"]),
        cwd: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Validate name (kebab-case, no special chars)
      const safeName = input.name.toLowerCase().replace(/[^a-z0-9-]/g, "-")
      if (!safeName || safeName.includes("..")) {
        throw new Error("Invalid agent name")
      }

      // Determine target directory
      let targetDir: string
      if (input.source === "project") {
        if (!input.cwd) {
          throw new Error("Project path (cwd) required for project agents")
        }
        targetDir = path.join(input.cwd, ".claude", "agents")
      } else {
        targetDir = claudeHomePath("agents")
      }

      const agentPath = path.join(targetDir, `${safeName}.md`)
      if (input.cwd) assertDevicePath(ctx, input.cwd)
      assertAgentWritePath(ctx, agentPath)

      // Ensure directory exists
      await fs.mkdir(targetDir, { recursive: true })

      // Check if already exists
      try {
        await fs.access(agentPath)
        throw new Error(`Agent "${safeName}" already exists`)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
          throw err
        }
      }

      // Generate and write file
      const content = generateAgentMd({
        name: safeName,
        description: input.description,
        prompt: input.prompt,
        tools: input.tools,
        disallowedTools: input.disallowedTools,
        model: input.model,
      })

      await fs.writeFile(agentPath, content, "utf-8")

      return {
        name: safeName,
        path: agentPath,
        source: input.source,
      }
    }),

  /**
   * Update an existing agent
   */
  update: publicProcedure
    .input(
      z.object({
        originalName: z.string(),
        name: z.string(),
        description: z.string(),
        prompt: z.string(),
        tools: z.array(z.string()).optional(),
        disallowedTools: z.array(z.string()).optional(),
        model: z.enum(VALID_AGENT_MODELS).optional(),
        source: z.enum(["user", "project"]),
        cwd: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      // Validate names
      const safeOriginalName = input.originalName.toLowerCase().replace(/[^a-z0-9-]/g, "-")
      const safeName = input.name.toLowerCase().replace(/[^a-z0-9-]/g, "-")
      if (!safeOriginalName || !safeName || safeName.includes("..")) {
        throw new Error("Invalid agent name")
      }

      // Determine target directory
      let targetDir: string
      if (input.source === "project") {
        if (!input.cwd) {
          throw new Error("Project path (cwd) required for project agents")
        }
        targetDir = path.join(input.cwd, ".claude", "agents")
      } else {
        targetDir = claudeHomePath("agents")
      }

      const originalPath = path.join(targetDir, `${safeOriginalName}.md`)
      const newPath = path.join(targetDir, `${safeName}.md`)
      if (input.cwd) assertDevicePath(ctx, input.cwd)
      assertAgentWritePath(ctx, originalPath)
      assertAgentWritePath(ctx, newPath)

      // Check original exists
      try {
        await fs.access(originalPath)
      } catch {
        throw new Error(`Agent "${safeOriginalName}" not found`)
      }

      // If renaming, check new name doesn't exist
      if (safeOriginalName !== safeName) {
        try {
          await fs.access(newPath)
          throw new Error(`Agent "${safeName}" already exists`)
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
            throw err
          }
        }
      }

      // Generate and write file
      const content = generateAgentMd({
        name: safeName,
        description: input.description,
        prompt: input.prompt,
        tools: input.tools,
        disallowedTools: input.disallowedTools,
        model: input.model,
      })

      // Delete old file if renaming
      if (safeOriginalName !== safeName) {
        await fs.unlink(originalPath)
      }

      await fs.writeFile(newPath, content, "utf-8")

      return {
        name: safeName,
        path: newPath,
        source: input.source,
      }
    }),

  /**
   * Delete an agent
   */
  delete: publicProcedure
    .input(
      z.object({
        name: z.string(),
        source: z.enum(["user", "project"]),
        cwd: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const safeName = input.name.toLowerCase().replace(/[^a-z0-9-]/g, "-")
      if (!safeName || safeName.includes("..")) {
        throw new Error("Invalid agent name")
      }

      let targetDir: string
      if (input.source === "project") {
        if (!input.cwd) {
          throw new Error("Project path (cwd) required for project agents")
        }
        targetDir = path.join(input.cwd, ".claude", "agents")
      } else {
        targetDir = claudeHomePath("agents")
      }

      const agentPath = path.join(targetDir, `${safeName}.md`)
      if (input.cwd) assertDevicePath(ctx, input.cwd)
      assertAgentWritePath(ctx, agentPath)

      await fs.unlink(agentPath)

      return { deleted: true }
    }),
})
