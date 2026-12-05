/**
 * Claude turn configuration on disk: the per-sub-chat isolated config dir
 * (with the user's skills/commands/agents/plugins/settings linked in) and the
 * MCP server configuration merged from ~/.claude.json, ~/.claude/.claude.json,
 * ~/.claude/mcp.json, the project's .mcp.json and approved plugins. File reads
 * are cached by mtime; the working-server cache is filled by the settings
 * discovery (`getAllMcpConfigHandler`).
 */
import * as fs from "fs/promises"
import * as os from "os"
import path from "path"
import { getRuntime } from "../../../runtime"
import {
  getMergedGlobalMcpServers,
  getMergedLocalProjectMcpServers,
  readClaudeDirConfig,
  readProjectMcpJson,
  resolveProjectPathFromWorktree,
  type ClaudeConfig,
  type McpServerConfig,
} from "../../claude-config"
import { clearClaudeQueryCache } from "../../claude/launch"
import { createLogger } from "../../log"
import { ensureMcpTokensFresh } from "../../mcp-auth"
import { importedMcpServers, refreshProjectOAuthTokens, selectMcpServersForRun, type McpCandidate } from "../../mcp-policy/select"
import { loadMcpPolicyState } from "../../mcp-policy/store"
import { isProjectOrigin, MCP_GLOBAL_ORIGIN } from "../../../../shared/mcp-policy"
import { discoverPluginMcpServers } from "../../plugins"
import { getApprovedPluginMcpServers, getEnabledPlugins } from "../../trpc/routers/claude-settings"
import { goraMcpForClaude } from "../../gora-plugins/active"
import { claudeHomeDir } from "../../claude-home"

const log = createLogger("claude-config")

/**
 * In-memory cache of working MCP server names (resets on app restart).
 * Key: "scope::serverName" where scope is "__global__" or projectPath;
 * value: true if working (has tools), false if failed.
 */
export const workingMcpServers = new Map<string, boolean>()

const GLOBAL_SCOPE = "__global__"
export function mcpCacheKey(scope: string | null, serverName: string): string {
  return `${scope ?? GLOBAL_SCOPE}::${serverName}`
}

// Which sub-chats already have their isolated config dir linked.
const symlinksCreated = new Set<string>()
// ~/.claude.json by mtime (avoid re-reading on every message).
const mcpConfigCache = new Map<string, { config: Record<string, any> | undefined; mtime: number }>()
// .mcp.json files by mtime.
const projectMcpJsonCache = new Map<string, { servers: Record<string, McpServerConfig>; mtime: number }>()

/** Clear every cache (account switch, tests). */
export function clearClaudeCaches(): void {
  clearClaudeQueryCache()
  symlinksCreated.clear()
  mcpConfigCache.clear()
  projectMcpJsonCache.clear()
  log.debug("caches cleared")
}

/** Forget discovered MCP state so the next settings read probes again. */
export function clearMcpConfigCaches(): void {
  workingMcpServers.clear()
  mcpConfigCache.clear()
  projectMcpJsonCache.clear()
}

/** Read a project's .mcp.json with mtime-based caching. */
export async function readProjectMcpJsonCached(projectPath: string): Promise<Record<string, McpServerConfig>> {
  try {
    const mcpJsonPath = path.join(projectPath, ".mcp.json")
    const stats = await fs.stat(mcpJsonPath).catch(() => null)
    if (!stats) return {}
    const cached = projectMcpJsonCache.get(mcpJsonPath)
    if (cached && cached.mtime === stats.mtimeMs) return cached.servers
    const servers = await readProjectMcpJson(projectPath)
    projectMcpJsonCache.set(mcpJsonPath, { servers, mtime: stats.mtimeMs })
    return servers
  } catch {
    return {}
  }
}

/** The isolated `CLAUDE_CONFIG_DIR` of a sub-chat (sessions never share ~/.claude). */
export function claudeConfigDirFor(subChatId: string): string {
  return path.join(getRuntime().host.paths.claudeSessions, subChatId)
}

/**
 * Create the sub-chat's isolated config dir and link the user's ~/.claude
 * assets (skills, commands, agents, plugins, settings.json, CLAUDE.md) into
 * it: the CLI looks for them under $CLAUDE_CONFIG_DIR (CLAUDE.md is its user
 * memory file). Linked once per sub-chat; a source that does not exist yet is
 * retried on the next turn.
 */
export async function prepareIsolatedConfigDir(subChatId: string): Promise<string> {
  const configDir = claudeConfigDirFor(subChatId)
  await fs.mkdir(configDir, { recursive: true })
  if (symlinksCreated.has(subChatId)) return configDir
  const homeClaudeDir = claudeHomeDir()
  const symlinkType = process.platform === "win32" ? "junction" : "dir"
  let complete = true
  let hadErrors = false
  const ensureSymlink = async (name: string, kind: "dir" | "file") => {
    const source = path.join(homeClaudeDir, name)
    const target = path.join(configDir, name)
    try {
      const sourceExists = await fs.stat(source).then(() => true).catch(() => false)
      const targetExists = await fs.lstat(target).then(() => true).catch(() => false)
      if (sourceExists && !targetExists) {
        if (kind === "dir") await fs.symlink(source, target, symlinkType)
        else await fs.symlink(source, target)
      }
      if (!sourceExists && !targetExists) complete = false
    } catch (error) {
      complete = false
      hadErrors = true
      log.warn(`failed to link ${name}:`, (error as Error).message)
    }
  }
  await ensureSymlink("skills", "dir")
  await ensureSymlink("commands", "dir")
  await ensureSymlink("agents", "dir")
  await ensureSymlink("plugins", "dir")
  await ensureSymlink("settings.json", "file")
  await ensureSymlink("CLAUDE.md", "file")
  if (complete) symlinksCreated.add(subChatId)
  else if (hadErrors) log.warn("config dir link setup incomplete, will retry on the next turn")
  return configDir
}

async function readClaudeJsonCached(): Promise<Record<string, any>> {
  const source = path.join(os.homedir(), ".claude.json")
  const stats = await fs.stat(source).catch(() => null)
  const mtime = stats?.mtimeMs ?? 0
  const cached = mcpConfigCache.get(source)
  if (cached && cached.mtime === mtime && mtime > 0) return cached.config ?? {}
  if (!stats) return {}
  const config = JSON.parse(await fs.readFile(source, "utf-8"))
  mcpConfigCache.set(source, { config, mtime })
  return config
}

/**
 * The user's MCP servers for a turn: project > global > approved plugin
 * servers, filtered to the ones discovery found working (unknown servers,
 * e.g. plugins not probed yet, are kept), with OAuth tokens refreshed.
 */
export async function resolveUserMcpServers(lookupPath: string): Promise<Record<string, McpServerConfig>> {
  // Resolve a worktree path to the original project path: policy and cache keys use it.
  const projectKey = resolveProjectPathFromWorktree(lookupPath) || lookupPath
  let allServers: Record<string, McpServerConfig>
  let origins: Record<string, string>
  try {
    const claudeConfig = await readClaudeJsonCached()
    let claudeDirConfig: ClaudeConfig = {}
    try { claudeDirConfig = await readClaudeDirConfig() } catch { /* ignore */ }
    const globalServers = await getMergedGlobalMcpServers(claudeConfig, claudeDirConfig)
    const projectConfigServers = await getMergedLocalProjectMcpServers(lookupPath, claudeConfig, claudeDirConfig)
    const projectMcpJsonServers = await readProjectMcpJsonCached(lookupPath)
    // Per-project config servers override .mcp.json
    const projectServers = { ...projectMcpJsonServers, ...projectConfigServers }
    const [enabledPluginSources, pluginMcpConfigs, approvedServers] = await Promise.all([
      getEnabledPlugins(), discoverPluginMcpServers(), getApprovedPluginMcpServers(),
    ])
    const candidates: Array<McpCandidate<McpServerConfig>> = []
    for (const pluginConfig of pluginMcpConfigs) {
      if (!enabledPluginSources.includes(pluginConfig.pluginSource)) continue
      for (const [name, serverConfig] of Object.entries(pluginConfig.mcpServers)) {
        if (globalServers[name] || projectServers[name]) continue
        if (approvedServers.includes(`${pluginConfig.pluginSource}:${name}`)) candidates.push({ name, origin: `plugin:${pluginConfig.pluginSource}`, config: serverConfig })
      }
    }
    // The servers the owner's plugins brought to Gora's registry (the same list every engine reads).
    for (const server of await goraMcpForClaude()) {
      if (globalServers[server.name] || projectServers[server.name]) continue
      candidates.push({ name: server.name, origin: `plugin:${server.owner}`, config: server.config as McpServerConfig })
    }
    for (const [name, config] of Object.entries(globalServers)) candidates.push({ name, origin: MCP_GLOBAL_ORIGIN, config })
    // Gora's policy (Settings → MCP → «Где работает») can open another
    // project's server to this one; its definition stays in that project.
    const { policies, credentials: storedCredentials } = await loadMcpPolicyState()
    for (const ref of importedMcpServers(policies, "claude", projectKey)) {
      const originServers = { ...(await readProjectMcpJsonCached(ref.origin)), ...(await getMergedLocalProjectMcpServers(ref.origin, claudeConfig, claudeDirConfig)) }
      const config = originServers[ref.name]
      if (config) candidates.push({ name: ref.name, origin: ref.origin, config })
    }
    for (const [name, config] of Object.entries(projectServers)) candidates.push({ name, origin: projectKey, config })
    const credentials = await refreshProjectOAuthTokens({
      engine: "claude", projectPath: projectKey, credentials: storedCredentials,
      servers: candidates.map((candidate) => ({ origin: candidate.origin, name: candidate.name, url: candidate.config.url })),
    })
    // Priority: project > imported > global > plugin, each only if the policy lets it run here.
    const selection = selectMcpServersForRun({ engine: "claude", projectPath: projectKey, candidates, policies, credentials })
    if (selection.skipped.length > 0) log.debug(`MCP policy kept out: ${selection.skipped.map((item) => `${item.name} (${item.reason})`).join(", ")}`)
    allServers = selection.servers
    origins = selection.origins
  } catch (error) {
    log.error("failed to read MCP config:", error)
    return {}
  }
  let selected = allServers
  if (workingMcpServers.size > 0) {
    selected = {}
    for (const [name, config] of Object.entries(allServers)) {
      const origin = origins[name]
      const key = mcpCacheKey(origin && isProjectOrigin(origin) ? origin : null, name)
      if (workingMcpServers.get(key) === true || !workingMcpServers.has(key)) selected[name] = config
    }
    const skipped = Object.keys(allServers).length - Object.keys(selected).length
    if (skipped > 0) log.debug(`filtered out ${skipped} non-working MCP server(s)`)
  }
  if (Object.keys(selected).length === 0) return selected
  // Refresh shared MCP OAuth tokens that are within 5 min of expiry (a
  // project's own credential carries no `_oauth`, refreshed above).
  return ensureMcpTokensFresh(selected, lookupPath)
}

/**
 * The SDK's thinking options of a text or spoken turn. A budget (Haiku 4.5's Вкл) is sent as such; «Выкл» (0) and a
 * spoken turn with no budget of its own switch thinking off; anything else sends nothing, so an adaptive model
 * decides itself how much to think (its depth follows `--effort`, set from the chat's level).
 */
export function claudeThinkingOptions(thinkingBudget: number | undefined, voiceTurn: boolean): { maxThinkingTokens?: number; thinking?: { type: "disabled" } } {
  return {
    ...(thinkingBudget ? { maxThinkingTokens: thinkingBudget } : {}),
    ...((thinkingBudget === 0 || (voiceTurn && !thinkingBudget)) && { thinking: { type: "disabled" as const } }),
  }
}
