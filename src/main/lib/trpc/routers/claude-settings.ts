import * as fs from "fs/promises"
import * as path from "path"
import * as os from "os"
import { randomUUID } from "crypto"
import { z } from "zod"
import { router, publicProcedure } from "../index"
import { claudeHomePath } from "../../claude-home"
import { getPluginState } from "../../gora-plugins/singletons"

const CLAUDE_SETTINGS_PATH = claudeHomePath("settings.json")

// Cache for enabled plugins to avoid repeated filesystem reads
let enabledPluginsCache: { plugins: string[]; timestamp: number } | null = null
const ENABLED_PLUGINS_CACHE_TTL_MS = 5000 // 5 seconds

// Cache for approved plugin MCP servers
let approvedMcpCache: { servers: string[]; timestamp: number } | null = null
const APPROVED_MCP_CACHE_TTL_MS = 5000 // 5 seconds

/**
 * Invalidate the enabled plugins cache
 * Call this when enabledPlugins setting changes
 */
export function invalidateEnabledPluginsCache(): void {
  enabledPluginsCache = null
}

/**
 * Invalidate the approved MCP servers cache
 * Call this when approvedPluginMcpServers setting changes
 */
export function invalidateApprovedMcpCache(): void {
  approvedMcpCache = null
}

/**
 * Read Claude settings.json file
 * Returns empty object if file doesn't exist
 */
async function readClaudeSettings(): Promise<Record<string, unknown>> {
  try {
    const content = await fs.readFile(CLAUDE_SETTINGS_PATH, "utf-8")
    return JSON.parse(content)
  } catch (error) {
    // File doesn't exist or is invalid JSON
    return {}
  }
}

/**
 * `enabledPlugins` of settings.json comes in two shapes: Gora's own array of
 * `marketplace:plugin`, and the object `{"plugin@marketplace": true}` that the
 * Claude Code CLI writes (`claude plugin install`). Both read as the array.
 */
export function normalizeEnabledPlugins(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string")
  if (!value || typeof value !== "object") return []
  return Object.entries(value as Record<string, unknown>)
    .filter(([, enabled]) => enabled === true)
    .map(([id]) => {
      const at = id.lastIndexOf("@")
      return at > 0 ? `${id.slice(at + 1)}:${id.slice(0, at)}` : id
    })
}

/** The CLI's key for a Gora plugin source: `marketplace:plugin` -> `plugin@marketplace`. */
function cliPluginKey(source: string): string {
  const colon = source.indexOf(":")
  return colon > 0 ? `${source.slice(colon + 1)}@${source.slice(0, colon)}` : source
}

/** Claude Code's own plugin loader for one plugin: on only where Gora needs it (hooks). */
export function setNativePluginEnabled(source: string, native: boolean): Promise<void> {
  return withSettingsLock(async () => {
    const settings = await readClaudeSettings()
    const current = settings.enabledPlugins
    const object = Array.isArray(current) ? Object.fromEntries(normalizeEnabledPlugins(current).map((item) => [cliPluginKey(item), true])) : { ...((current as Record<string, unknown> | undefined) ?? {}) }
    const key = cliPluginKey(source)
    // A plugin that is not in the file and is switched off needs no entry.
    if (!native && !(key in object)) return
    object[key] = native
    settings.enabledPlugins = object
    await writeClaudeSettings(settings)
    invalidateEnabledPluginsCache()
  })
}

/** Turns a legacy `enabledPlugins` array into the CLI's object so `claude plugin install` can keep working on the file. */
export function migrateEnabledPlugins(): Promise<void> {
  return withSettingsLock(async () => {
    const settings = await readClaudeSettings()
    if (!Array.isArray(settings.enabledPlugins)) return
    settings.enabledPlugins = Object.fromEntries(normalizeEnabledPlugins(settings.enabledPlugins).map((source) => [cliPluginKey(source), true]))
    await writeClaudeSettings(settings)
    invalidateEnabledPluginsCache()
  })
}

/**
 * Get list of enabled plugin identifiers from settings.json
 * Plugins are DISABLED by default — only plugins explicitly in this list are active.
 * Returns empty array if no plugins have been enabled.
 * Results are cached for 5 seconds to reduce filesystem reads.
 */
export async function getEnabledPlugins(): Promise<string[]> {
  // Return cached result if still valid
  if (enabledPluginsCache && Date.now() - enabledPluginsCache.timestamp < ENABLED_PLUGINS_CACHE_TTL_MS) {
    return enabledPluginsCache.plugins
  }

  const settings = await readClaudeSettings()
  // Plugins Gora manages follow Gora's own switch; the rest follow settings.json.
  const managed = await getPluginState().list().catch(() => ({}))
  const plugins = [
    ...normalizeEnabledPlugins(settings.enabledPlugins).filter((source) => !(source in managed)),
    ...Object.entries(managed).filter(([, plugin]) => plugin.enabled).map(([source]) => source),
  ]

  enabledPluginsCache = { plugins, timestamp: Date.now() }
  return plugins
}

/**
 * Get list of approved plugin MCP server identifiers from settings.json
 * Format: "{pluginSource}:{serverName}" e.g., "ccsetup:ccsetup:context7"
 * Returns empty array if no approved servers
 * Results are cached for 5 seconds to reduce filesystem reads
 */
export async function getApprovedPluginMcpServers(): Promise<string[]> {
  // Return cached result if still valid
  if (approvedMcpCache && Date.now() - approvedMcpCache.timestamp < APPROVED_MCP_CACHE_TTL_MS) {
    return approvedMcpCache.servers
  }

  const settings = await readClaudeSettings()
  const servers = Array.isArray(settings.approvedPluginMcpServers)
    ? settings.approvedPluginMcpServers as string[]
    : []

  approvedMcpCache = { servers, timestamp: Date.now() }
  return servers
}

/**
 * Check if a plugin MCP server is approved
 */
export async function isPluginMcpApproved(pluginSource: string, serverName: string): Promise<boolean> {
  const approved = await getApprovedPluginMcpServers()
  const identifier = `${pluginSource}:${serverName}`
  return approved.includes(identifier)
}

/**
 * Write Claude settings.json file
 * Creates the .claude directory if it doesn't exist
 */
async function writeClaudeSettings(settings: Record<string, unknown>): Promise<void> {
  const dir = path.dirname(CLAUDE_SETTINGS_PATH)
  await fs.mkdir(dir, { recursive: true })
  // A unique temporary file and a rename: a reader (the Claude CLI) never sees half a file.
  const temporary = `${CLAUDE_SETTINGS_PATH}.${process.pid}.${randomUUID()}.tmp`
  await fs.writeFile(temporary, JSON.stringify(settings, null, 2), "utf-8")
  await fs.rename(temporary, CLAUDE_SETTINGS_PATH)
}

// Every read-modify-write of settings.json runs one at a time, so two switches never start from the same old text.
let settingsLock: Promise<unknown> = Promise.resolve()
function withSettingsLock<T>(task: () => Promise<T>): Promise<T> {
  const run = settingsLock.then(task, task)
  settingsLock = run.catch(() => undefined)
  return run
}

export const claudeSettingsRouter = router({
  /**
   * Get the includeCoAuthoredBy setting
   * Returns true if setting is not explicitly set to false
   */
  getIncludeCoAuthoredBy: publicProcedure.query(async () => {
    const settings = await readClaudeSettings()
    // Default is true (include co-authored-by)
    // Only return false if explicitly set to false
    return settings.includeCoAuthoredBy !== false
  }),

  /**
   * Set the includeCoAuthoredBy setting
   */
  setIncludeCoAuthoredBy: publicProcedure
    .input(z.object({ enabled: z.boolean() }))
    .mutation(({ input }) => withSettingsLock(async () => {
      const settings = await readClaudeSettings()

      if (input.enabled) {
        // Remove the setting to use default (true)
        delete settings.includeCoAuthoredBy
      } else {
        // Explicitly set to false to disable
        settings.includeCoAuthoredBy = false
      }

      await writeClaudeSettings(settings)
      return { success: true }
    })),

  /**
   * Get list of enabled plugins
   * Plugins are disabled by default — only explicitly enabled ones are active.
   */
  getEnabledPlugins: publicProcedure.query(async () => {
    return await getEnabledPlugins()
  }),

  /**
   * Set a plugin's enabled state
   * Plugins are disabled by default — adding to enabledPlugins activates them.
   */
  setPluginEnabled: publicProcedure
    .input(
      z.object({
        pluginSource: z.string(),
        enabled: z.boolean(),
      })
    )
    .mutation(async ({ input }) => {
      // A plugin Gora manages: its switch is Gora's (skills, servers, native loader for hooks).
      const { setManagedPluginEnabled } = await import("../../gora-plugins/toggle")
      if (await setManagedPluginEnabled(input.pluginSource, input.enabled)) {
        invalidateEnabledPluginsCache()
        return { success: true }
      }
      return withSettingsLock(async () => {
      const settings = await readClaudeSettings()
      if (settings.enabledPlugins && typeof settings.enabledPlugins === "object" && !Array.isArray(settings.enabledPlugins)) {
        // The CLI's own shape (after a catalog install): keep it, so the CLI and the SDK read the same switch.
        settings.enabledPlugins = { ...(settings.enabledPlugins as Record<string, unknown>), [cliPluginKey(input.pluginSource)]: input.enabled }
        await writeClaudeSettings(settings)
        invalidateEnabledPluginsCache()
        return { success: true }
      }
      const enabledPlugins = Array.isArray(settings.enabledPlugins)
        ? (settings.enabledPlugins as string[])
        : []

      if (input.enabled && !enabledPlugins.includes(input.pluginSource)) {
        enabledPlugins.push(input.pluginSource)
      } else if (!input.enabled) {
        const index = enabledPlugins.indexOf(input.pluginSource)
        if (index > -1) enabledPlugins.splice(index, 1)
      }

      settings.enabledPlugins = enabledPlugins
      await writeClaudeSettings(settings)
      invalidateEnabledPluginsCache()
      return { success: true }
      })
    }),

  /**
   * Get list of approved plugin MCP servers
   */
  getApprovedPluginMcpServers: publicProcedure.query(async () => {
    return await getApprovedPluginMcpServers()
  }),

  /**
   * Approve a plugin MCP server
   * Identifier format: "{pluginSource}:{serverName}"
   */
  approvePluginMcpServer: publicProcedure
    .input(z.object({ identifier: z.string() }))
    .mutation(({ input }) => withSettingsLock(async () => {
      const settings = await readClaudeSettings()
      const approved = Array.isArray(settings.approvedPluginMcpServers)
        ? (settings.approvedPluginMcpServers as string[])
        : []

      if (!approved.includes(input.identifier)) {
        approved.push(input.identifier)
      }

      settings.approvedPluginMcpServers = approved
      await writeClaudeSettings(settings)
      invalidateApprovedMcpCache()
      return { success: true }
    })),

  /**
   * Revoke approval for a plugin MCP server
   * Identifier format: "{pluginSource}:{serverName}"
   */
  revokePluginMcpServer: publicProcedure
    .input(z.object({ identifier: z.string() }))
    .mutation(({ input }) => withSettingsLock(async () => {
      const settings = await readClaudeSettings()
      const approved = Array.isArray(settings.approvedPluginMcpServers)
        ? (settings.approvedPluginMcpServers as string[])
        : []

      const index = approved.indexOf(input.identifier)
      if (index > -1) {
        approved.splice(index, 1)
      }

      settings.approvedPluginMcpServers = approved
      await writeClaudeSettings(settings)
      invalidateApprovedMcpCache()
      return { success: true }
    })),

  /**
   * Approve all MCP servers from a plugin
   * Takes the pluginSource (e.g., "ccsetup:ccsetup") and list of server names
   */
  approveAllPluginMcpServers: publicProcedure
    .input(z.object({
      pluginSource: z.string(),
      serverNames: z.array(z.string()),
    }))
    .mutation(({ input }) => withSettingsLock(async () => {
      const settings = await readClaudeSettings()
      const approved = Array.isArray(settings.approvedPluginMcpServers)
        ? (settings.approvedPluginMcpServers as string[])
        : []

      for (const serverName of input.serverNames) {
        const identifier = `${input.pluginSource}:${serverName}`
        if (!approved.includes(identifier)) {
          approved.push(identifier)
        }
      }

      settings.approvedPluginMcpServers = approved
      await writeClaudeSettings(settings)
      invalidateApprovedMcpCache()
      return { success: true }
    })),

  /**
   * Revoke all MCP servers from a plugin
   * Removes all identifiers matching "{pluginSource}:*"
   */
  revokeAllPluginMcpServers: publicProcedure
    .input(z.object({
      pluginSource: z.string(),
    }))
    .mutation(({ input }) => withSettingsLock(async () => {
      const settings = await readClaudeSettings()
      const approved = Array.isArray(settings.approvedPluginMcpServers)
        ? (settings.approvedPluginMcpServers as string[])
        : []

      const prefix = `${input.pluginSource}:`
      settings.approvedPluginMcpServers = approved.filter((id) => !id.startsWith(prefix))
      await writeClaudeSettings(settings)
      invalidateApprovedMcpCache()
      return { success: true }
    })),
})
