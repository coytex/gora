/**
 * Gora's MCP policy (scope: everywhere or selected projects) applied to the
 * built-in servers (shared/builtin-mcp.ts): Blender, interix, scrapling and
 * decisions. A built-in has no engine config to attach a policy to, so its
 * policy key is the user-level `claude::__global__::<name>` and one choice
 * governs every engine. Default: everywhere (the policy model's default for
 * a user-level server), so a server is on for all projects until the owner
 * changes it. A stored policy with the scope "selected projects" and none
 * ticked turns it off. The main chat (hub) never got Blender and still does
 * not (HUB_EXCLUDED_BUILTINS); the others are there unless the owner turns
 * them off for the main chat in Инструменты агентов (agent-toolsets).
 */
import { AGENT_TOOLSETS, type AgentToolsetId } from "../../../shared/agent-toolsets"
import { HUB_EXCLUDED_BUILTINS, POLICY_GATED_BUILTINS } from "../../../shared/builtin-mcp"
import { MCP_GLOBAL_ORIGIN } from "../../../shared/mcp-policy"
import { createLogger } from "../log"

const log = createLogger("builtin-mcp-policy")

export { HUB_EXCLUDED_BUILTINS, POLICY_GATED_BUILTINS }

export const builtinPolicyRef = (name: string) => ({ engine: "claude" as const, origin: MCP_GLOBAL_ORIGIN, name })

/** The agent toolset a built-in server belongs to. */
export function toolsetOfBuiltin(name: string): AgentToolsetId | null {
  const found = Object.values(AGENT_TOOLSETS).find((spec) => spec.kind === "mcp" && spec.mcpServers.includes(name))
  return found?.id ?? null
}

export interface BuiltinPolicyOptions {
  /** The session is the main chat or a document chat: Blender is left out, the rest follows the toolset's «main chat» switch. */
  hub?: boolean
}

/** The names (of those given) the policy lets run in a session of `projectPath` (null: no project). */
export async function allowedBuiltinNames(names: string[], projectPath: string | null, options: BuiltinPolicyOptions = {}): Promise<Set<string>> {
  const hub = options.hub === true
  const candidates = hub ? names.filter((name) => !HUB_EXCLUDED_BUILTINS.has(name)) : names
  const allowed = new Set(candidates.filter((name) => !POLICY_GATED_BUILTINS.has(name)))
  const gated = candidates.filter((name) => POLICY_GATED_BUILTINS.has(name))
  if (gated.length === 0) return allowed
  try {
    if (hub) {
      const { getAgentToolsets } = await import("../agent-toolsets")
      const toolsets = getAgentToolsets()
      for (const name of gated) {
        const set = toolsetOfBuiltin(name)
        if (!set || (await toolsets.decide(set, { hub: true, projectPath: null }))) allowed.add(name)
      }
      return allowed
    }
    const [{ loadMcpPolicyState }, { decideMcpServer }] = await Promise.all([import("../mcp-policy/store"), import("../mcp-policy/policy")])
    const { policies } = await loadMcpPolicyState()
    for (const name of gated) {
      if (decideMcpServer({ ref: builtinPolicyRef(name), config: {}, projectPath, policies, credentials: null }).include) allowed.add(name)
    }
  } catch (error) {
    // The policy could not be read. interix, scrapling and decisions were always on before the policy existed, so they stay on
    // (a read error must not take the browser away from every session); Blender, which is new and heavy, is left out.
    // A missing or corrupt policy file is not this case: the store itself returns the default scopes for those.
    log.error(`MCP policy unreadable, keeping ${gated.filter((name) => name !== "blender").join(", ") || "nothing"} on:`, error)
    for (const name of gated) if (name !== "blender") allowed.add(name)
  }
  return allowed
}

export async function applyBuiltinMcpPolicy<T extends { name: string }>(servers: T[], projectPath: string | null, options: BuiltinPolicyOptions = {}): Promise<T[]> {
  const allowed = await allowedBuiltinNames(servers.map((server) => server.name), projectPath, options)
  return servers.filter((server) => allowed.has(server.name))
}

export async function applyBuiltinMcpPolicyRecord<T>(record: Record<string, T>, projectPath: string | null, options: BuiltinPolicyOptions = {}): Promise<Record<string, T>> {
  const allowed = await allowedBuiltinNames(Object.keys(record), projectPath, options)
  return Object.fromEntries(Object.entries(record).filter(([name]) => allowed.has(name)))
}

/**
 * Part of an ACP provider's reuse identity (with its leading colon, or empty when there is nothing to add, so
 * other engines' fingerprints stay as they were): a project-bound server's env (Blender's project folder) must not be
 * reused across projects. The other built-ins have no project in their env.
 */
const PROJECT_BOUND_BUILTINS: ReadonlySet<string> = new Set(["blender"])

export function builtinFingerprint(servers: Array<{ name: string; env?: Array<{ name: string; value: string }> }>): string {
  const parts = servers
    .filter((server) => PROJECT_BOUND_BUILTINS.has(server.name))
    .map((server) => `${server.name}:${server.env?.find((entry) => entry.name === "GORA_BLENDER_PROJECT_DIR")?.value ?? ""}`)
  return parts.length ? `:${parts.join(",")}` : ""
}
