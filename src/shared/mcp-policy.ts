/**
 * Gora's own MCP server policy, shared by main and the renderer: where a
 * server works (every project or only the selected ones) and whose credentials
 * a run uses (one shared login/key or each project's own).
 *
 * A server is identified by its engine, the config it is defined in (its
 * origin: the user-level config, a project path, a plugin) and its name. The
 * definition stays where it is; the policy only decides which runs get it.
 * A server without a stored policy keeps the scope it had before: user-level
 * and plugin servers work everywhere, a project's own server in that project.
 */
export type McpPolicyEngine = "claude" | "codex"
export type McpScopeMode = "global" | "projects"
export type McpAuthMode = "shared" | "per-project"

/** Origin of a server defined at user level (~/.claude.json, ~/.codex/config.toml). */
export const MCP_GLOBAL_ORIGIN = "__global__"

export interface McpServerRef {
  engine: McpPolicyEngine
  /** MCP_GLOBAL_ORIGIN, a project path or `plugin:<source>`. */
  origin: string
  name: string
}

export interface McpServerPolicy {
  scope: McpScopeMode
  /** Project paths the server works in when `scope` is "projects". */
  projects: string[]
  auth: McpAuthMode
}

export function mcpPolicyKey(ref: McpServerRef): string {
  return `${ref.engine}::${ref.origin}::${ref.name}`
}

export function isProjectOrigin(origin: string): boolean {
  return origin !== MCP_GLOBAL_ORIGIN && !origin.startsWith("plugin:")
}

export function defaultMcpServerPolicy(ref: Pick<McpServerRef, "origin">): McpServerPolicy {
  return isProjectOrigin(ref.origin)
    ? { scope: "projects", projects: [ref.origin], auth: "shared" }
    : { scope: "global", projects: [], auth: "shared" }
}

/** A project's credential as the renderer sees it: kinds and masked previews only. */
export interface McpCredentialStatus {
  projectPath: string
  oauth: boolean
  /** Set when the OAuth access token is past its expiry (a refresh may still work). */
  expired?: boolean
  /** Header / env names with masked values. */
  keys: Record<string, string>
}

export interface McpServerPolicyView {
  policy: McpServerPolicy
  /** False while the server runs on its default (pre-policy) scope. */
  stored: boolean
  credentials: McpCredentialStatus[]
}

/** «••••1a2b»: the last four characters of a long value, nothing of a short one. */
export function maskSecret(value: string): string {
  const trimmed = value.trim()
  return trimmed.length >= 16 ? `••••${trimmed.slice(-4)}` : "••••"
}

/** Header and env names a per-project key may set (a TOML-path segment, no dots). */
export const MCP_CREDENTIAL_KEY_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
