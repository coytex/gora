/**
 * Read-only lookups into the engines' own MCP definitions for policy actions
 * (a project login needs the server URL), and the masking of the configs the
 * settings screen receives.
 */
import { maskSecret, MCP_GLOBAL_ORIGIN, type McpServerRef } from "../../../shared/mcp-policy"
import {
  getMergedGlobalMcpServers,
  getMergedLocalProjectMcpServers,
  readClaudeConfig,
  readClaudeDirConfig,
  readProjectMcpJson,
  type ClaudeConfig,
} from "../claude-config"
import { discoverPluginMcpServers } from "../plugins"

export async function resolveMcpServerUrl(ref: McpServerRef): Promise<string | undefined> {
  if (ref.engine === "codex") {
    const { resolveCodexMcpSnapshot } = await import("../codex-cli")
    const snapshot = await resolveCodexMcpSnapshot({ lookupPath: ref.origin === MCP_GLOBAL_ORIGIN ? null : ref.origin })
    return snapshot.entries?.find((entry) => entry.name === ref.name)?.transport.url ?? undefined
  }
  if (ref.origin.startsWith("plugin:")) {
    const source = ref.origin.slice("plugin:".length)
    const plugin = (await discoverPluginMcpServers()).find((item) => item.pluginSource === source)
    return plugin?.mcpServers[ref.name]?.url
  }
  const config = await readClaudeConfig()
  let dirConfig: ClaudeConfig = {}
  try { dirConfig = await readClaudeDirConfig() } catch { /* ignore */ }
  if (ref.origin === MCP_GLOBAL_ORIGIN) return (await getMergedGlobalMcpServers(config, dirConfig))[ref.name]?.url
  const local = await getMergedLocalProjectMcpServers(ref.origin, config, dirConfig)
  return local[ref.name]?.url ?? (await readProjectMcpJson(ref.origin))[ref.name]?.url
}

function maskRecord(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, typeof item === "string" ? maskSecret(item) : "••••"]))
}

/**
 * What the settings screen may hold of a server config: no OAuth tokens, and
 * header / env values masked (the screen shows only their names).
 */
export function redactMcpConfigForUi(config: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...config }
  if ("_oauth" in next) {
    delete next._oauth
    next.oauthSignedIn = true
  }
  for (const field of ["headers", "env", "http_headers"]) {
    if (field in next) next[field] = maskRecord(next[field])
  }
  return next
}
