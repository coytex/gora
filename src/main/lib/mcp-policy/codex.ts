/**
 * Codex under Gora's MCP policy. Codex itself loads ~/.codex/config.toml and
 * the project's trusted .codex/config.toml, so a server is kept out of a run
 * with a per-run config override (`mcp_servers.<name>.enabled = false`), and
 * a project's own credential goes in as `http_headers` / `env` overrides.
 * The overrides travel in the codex-acp adapter's CODEX_CONFIG (merged into
 * each session's config, like `codex -c`); config.toml is never edited.
 * Servers another project defines and the policy opens here are added to the
 * session's `mcpServers`.
 */
import { MCP_CREDENTIAL_KEY_PATTERN, MCP_GLOBAL_ORIGIN, type McpServerRef } from "../../../shared/mcp-policy"
import { credentialOverrides, effectiveMcpPolicy, isMcpServerInScope, resolveMcpAuth, type McpCredentialFile, type McpPolicyFile, type McpProjectCredential } from "./policy"

type Pair = { name: string; value: string }
export type CodexPolicyServer = { name: string } & (
  | { type?: "stdio"; command: string; args: string[]; env: Pair[] }
  | { type: "http"; url: string; headers: Pair[] }
)
export type CodexPolicyEntry = { name: string; enabled: boolean; transport: { type: string } }

const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]+$/

export function hasCodexPolicies(policies: McpPolicyFile | null | undefined): boolean {
  return Object.keys(policies?.servers ?? {}).some((key) => key.startsWith("codex::"))
}

function withPairs(pairs: Pair[], values: Record<string, string>): Pair[] {
  const merged = new Map(pairs.map((pair) => [pair.name, pair.value]))
  for (const [name, value] of Object.entries(values)) merged.set(name, value)
  return [...merged].map(([name, value]) => ({ name, value }))
}

function patchServer<S extends CodexPolicyServer>(server: S, credential: McpProjectCredential): S {
  const { headers, env } = credentialOverrides(credential)
  if (server.type === "http") {
    // The shared bearer header never goes with a project's own credential.
    const shared = server.headers.filter((pair) => pair.name.toLowerCase() !== "authorization")
    return { ...server, headers: withPairs(shared, headers) }
  }
  return { ...server, env: withPairs((server as Extract<CodexPolicyServer, { env: Pair[] }>).env, env) }
}

export function applyCodexMcpPolicy<S extends CodexPolicyServer>(params: {
  projectPath: string | null
  /** The session's candidates: native servers of this project plus Gora's built-ins. */
  sessionServers: S[]
  /** What Codex itself loads for this project (`codex mcp list` in it). */
  nativeEntries: CodexPolicyEntry[]
  /** Native names defined at user level (the rest come from the project's own config). */
  globalNames: ReadonlySet<string>
  /** Other projects' servers opened to this project by their policy. */
  imported: Array<{ origin: string; server: S }>
  policies: McpPolicyFile | null | undefined
  credentials: McpCredentialFile | null | undefined
}): { sessionServers: S[]; configOverrides: Record<string, unknown>; skipped: string[] } {
  const configOverrides: Record<string, unknown> = {}
  const drop = new Set<string>()
  const patched = new Map<string, S>()
  const skipped: string[] = []
  const nativeNames = new Set(params.nativeEntries.map((entry) => entry.name))
  const byName = new Map(params.sessionServers.map((server) => [server.name, server]))

  for (const entry of params.nativeEntries) {
    if (!entry.enabled) continue
    const origin = params.globalNames.has(entry.name) || params.projectPath === null ? MCP_GLOBAL_ORIGIN : params.projectPath
    const ref: McpServerRef = { engine: "codex", origin, name: entry.name }
    const policy = effectiveMcpPolicy(params.policies, ref)
    const validName = SERVER_NAME_PATTERN.test(entry.name)
    const auth = isMcpServerInScope(policy, params.projectPath) ? resolveMcpAuth(policy, params.credentials, ref, params.projectPath) : null
    if (!auth || (auth.mode === "per-project" && !auth.credential)) {
      skipped.push(entry.name)
      drop.add(entry.name)
      if (validName) configOverrides[`mcp_servers.${entry.name}.enabled`] = false
      else console.warn("[mcp-policy] a Codex server name cannot be disabled by override; it may still load from config.toml")
      continue
    }
    if (auth.mode === "shared" || !auth.credential || !validName) continue
    const { headers, env } = credentialOverrides(auth.credential)
    const isHttp = entry.transport.type !== "stdio"
    for (const [name, value] of Object.entries(isHttp ? headers : env)) {
      if (MCP_CREDENTIAL_KEY_PATTERN.test(name)) configOverrides[`mcp_servers.${entry.name}.${isHttp ? "http_headers" : "env"}.${name}`] = value
    }
    const server = byName.get(entry.name)
    if (server) patched.set(entry.name, patchServer(server, auth.credential))
  }

  const sessionServers = params.sessionServers
    .filter((server) => !drop.has(server.name))
    .map((server) => patched.get(server.name) ?? server)
  const present = new Set(sessionServers.map((server) => server.name))
  for (const { origin, server } of params.imported) {
    if (nativeNames.has(server.name) || present.has(server.name)) continue
    const ref: McpServerRef = { engine: "codex", origin, name: server.name }
    const policy = effectiveMcpPolicy(params.policies, ref)
    if (!isMcpServerInScope(policy, params.projectPath)) continue
    const auth = resolveMcpAuth(policy, params.credentials, ref, params.projectPath)
    if (auth.mode === "per-project" && !auth.credential) {
      skipped.push(server.name)
      continue
    }
    sessionServers.push(auth.mode === "per-project" && auth.credential ? patchServer(server, auth.credential) : server)
    present.add(server.name)
  }
  return { sessionServers, configOverrides, skipped }
}

/** Merge policy overrides into an existing CODEX_CONFIG value (JSON object), if any. */
export function mergeCodexConfigEnv(existing: string | undefined, overrides: Record<string, unknown>): string | undefined {
  if (Object.keys(overrides).length === 0) return existing
  let base: Record<string, unknown> = {}
  if (existing) {
    try {
      const parsed = JSON.parse(existing)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) base = parsed
    } catch { /* an unreadable value is replaced */ }
  }
  return JSON.stringify({ ...base, ...overrides })
}

