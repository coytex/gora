/**
 * The Codex half of a launch under Gora's MCP policy: which native servers
 * stay out of this project's session (config overrides), which project
 * credentials go in, and which other projects' servers are added.
 * No stored Codex policy → nothing changes (today's behaviour, no extra probe).
 */
import { MCP_GLOBAL_ORIGIN } from "../../../shared/mcp-policy"
import { resolveCodexMcpSnapshot, type CodexMcpServerForSession, type CodexMcpSnapshot } from "../codex-cli"
import { applyCodexMcpPolicy, hasCodexPolicies } from "./codex"
import { importedMcpServers, refreshProjectOAuthTokens } from "./select"
import { loadMcpPolicyState } from "./store"

export async function applyCodexLaunchPolicy(
  lookupPath: string,
  snapshot: CodexMcpSnapshot,
): Promise<{ sessionServers: CodexMcpServerForSession[]; codexConfig?: Record<string, unknown> }> {
  const { policies, credentials: stored } = await loadMcpPolicyState()
  if (!hasCodexPolicies(policies)) return { sessionServers: snapshot.mcpServersForSession }
  const projectPath = lookupPath && lookupPath !== MCP_GLOBAL_ORIGIN ? lookupPath : null
  const entries = snapshot.entries ?? []

  // A native server is user-level when ~/.codex/config.toml defines it the same way.
  let globalNames = new Set(entries.map((entry) => entry.name))
  if (projectPath) {
    try {
      const global = await resolveCodexMcpSnapshot({ lookupPath: null })
      const identity = new Map((global.entries ?? []).map((entry) => [entry.name, JSON.stringify(entry.transport)]))
      globalNames = new Set(entries.filter((entry) => identity.get(entry.name) === JSON.stringify(entry.transport)).map((entry) => entry.name))
    } catch {
      // Origin unknown: treat them as user-level, the default scope of which is everywhere.
    }
  }

  const imported: Array<{ origin: string; server: CodexMcpServerForSession }> = []
  for (const ref of importedMcpServers(policies, "codex", projectPath)) {
    try {
      const other = await resolveCodexMcpSnapshot({ lookupPath: ref.origin, forSession: true })
      const server = other.mcpServersForSession.find((item) => item.name === ref.name)
      if (server) imported.push({ origin: ref.origin, server })
    } catch {
      // The other project cannot be read now; its server just stays out.
    }
  }

  const credentials = await refreshProjectOAuthTokens({
    engine: "codex",
    projectPath,
    credentials: stored,
    servers: [
      ...entries.map((entry) => ({
        origin: globalNames.has(entry.name) || !projectPath ? MCP_GLOBAL_ORIGIN : projectPath,
        name: entry.name,
        url: entry.transport.url ?? undefined,
      })),
      ...imported.map(({ origin, server }) => ({ origin, name: server.name, url: server.type === "http" ? server.url : undefined })),
    ],
  })

  const result = applyCodexMcpPolicy({
    projectPath,
    sessionServers: snapshot.mcpServersForSession,
    nativeEntries: entries,
    globalNames,
    imported,
    policies,
    credentials,
  })
  return {
    sessionServers: result.sessionServers,
    ...(Object.keys(result.configOverrides).length > 0 ? { codexConfig: result.configOverrides } : {}),
  }
}
