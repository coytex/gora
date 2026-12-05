/**
 * The owner's policy for agent toolsets (contract: src/shared/agent-toolsets.ts). Two homes, one view:
 *  - "gora" sets (Студия image/video, media processing): kv `agent_toolsets`, `{ policies, guard, defaults }`.
 *  - "mcp" sets (Blender, browser, decisions): the switch and the scope are written through to the MCP policy
 *    (`claude::__global__::<server>`), so Settings → MCP and Инструменты агентов never disagree. Only the «main chat» flag lives in kv.
 * Everything is injected (kv, MCP policy port) so the rules run in tests without a database or files.
 */
import {
  AGENT_TOOLSETS, AGENT_TOOLSET_IDS, DEFAULT_AGENT_SPEND_GUARD, DEFAULT_AGENT_TOOLSET_POLICY,
  agentSpendGuardSchema, agentStudioDefaultsSchema, agentToolsetPolicySchema,
  type AgentSpendGuard, type AgentStudioDefaults, type AgentToolsetId, type AgentToolsetPolicy, type AgentToolsetsPatch,
} from "../../../shared/agent-toolsets"
import type { McpServerPolicy } from "../../../shared/mcp-policy"

export const AGENT_TOOLSETS_KV_KEY = "agent_toolsets"
export const DEFAULT_AGENT_STUDIO_DEFAULTS: AgentStudioDefaults = { image: null, video: null, speech: null, music: null, sfx: null, transcribe: null }

export interface AgentToolsetsState {
  policies: Partial<Record<AgentToolsetId, AgentToolsetPolicy>>
  guard: AgentSpendGuard
  defaults: AgentStudioDefaults
}

export interface KvPort {
  get(key: string): string | null
  set(key: string, value: string): void
}

/** The MCP policy as far as the toolsets need it: scope of one built-in server. */
export interface McpScopePort {
  read(server: string): Promise<McpServerPolicy>
  /** Writes scope and project list; the auth mode of the stored policy stays. */
  write(server: string, scope: { scope: "global" | "projects"; projects: string[] }): Promise<void>
}

export interface DecideContext {
  /** The session is the main chat (hub). */
  hub: boolean
  /** The project folder of the session; null without one. */
  projectPath: string | null
}

export interface AgentToolsets {
  state(): AgentToolsetsState
  guard(): AgentSpendGuard
  defaults(): AgentStudioDefaults
  /** The policy as the owner sees it (MCP sets read the MCP policy). */
  policy(id: AgentToolsetId): Promise<AgentToolsetPolicy>
  /** Whether the set is on for a session. When the MCP policy cannot be read the set is on, except Blender. */
  decide(id: AgentToolsetId, context: DecideContext): Promise<boolean>
  /** Same for the sets Gora provides itself (no MCP involved), synchronously: tool maps are built synchronously. MCP sets: false. */
  decideGora(id: AgentToolsetId, context: DecideContext): boolean
  update(patch: AgentToolsetsPatch): Promise<void>
}

function readState(kv: KvPort): AgentToolsetsState {
  let raw: unknown = null
  try {
    const text = kv.get(AGENT_TOOLSETS_KV_KEY)
    raw = text ? JSON.parse(text) : null
  } catch {
    raw = null
  }
  const record = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>
  const policies: AgentToolsetsState["policies"] = {}
  const stored = typeof record.policies === "object" && record.policies !== null ? (record.policies as Record<string, unknown>) : {}
  for (const id of AGENT_TOOLSET_IDS) {
    const parsed = agentToolsetPolicySchema.safeParse(stored[id])
    if (parsed.success) policies[id] = parsed.data
  }
  const guard = agentSpendGuardSchema.safeParse(record.guard)
  const defaults = agentStudioDefaultsSchema.safeParse(record.defaults)
  return {
    policies,
    guard: guard.success ? guard.data : { ...DEFAULT_AGENT_SPEND_GUARD },
    defaults: defaults.success ? defaults.data : { ...DEFAULT_AGENT_STUDIO_DEFAULTS },
  }
}

const isOff = (policy: McpServerPolicy): boolean => policy.scope === "projects" && policy.projects.length === 0

export function createAgentToolsets(deps: { kv: KvPort; mcp: McpScopePort }): AgentToolsets {
  const { kv, mcp } = deps
  const state = () => readState(kv)
  const stored = (id: AgentToolsetId): AgentToolsetPolicy => state().policies[id] ?? { ...DEFAULT_AGENT_TOOLSET_POLICY }
  const hubFlag = (id: AgentToolsetId): boolean => AGENT_TOOLSETS[id].hubCapable && stored(id).hub

  async function policy(id: AgentToolsetId): Promise<AgentToolsetPolicy> {
    const own = stored(id)
    const spec = AGENT_TOOLSETS[id]
    if (spec.kind === "gora") return { ...own, hub: spec.hubCapable && own.hub }
    const scope = await mcp.read(spec.mcpServers[0]!)
    return {
      enabled: !isOff(scope),
      hub: hubFlag(id),
      projects: scope.scope === "global" || isOff(scope) ? "all" : "selected",
      projectPaths: scope.scope === "projects" ? scope.projects : [],
    }
  }

  function decideGora(id: AgentToolsetId, context: DecideContext): boolean {
    const spec = AGENT_TOOLSETS[id]
    if (spec.kind !== "gora") return false
    const own = stored(id)
    if (!own.enabled) return false
    if (context.hub) return spec.hubCapable && own.hub
    if (own.projects === "all") return true
    return context.projectPath !== null && own.projectPaths.includes(context.projectPath)
  }

  async function decide(id: AgentToolsetId, context: DecideContext): Promise<boolean> {
    const spec = AGENT_TOOLSETS[id]
    if (spec.kind === "gora") return decideGora(id, context)
    if (context.hub && !hubFlag(id)) return false
    // A set runs when ANY of its servers is on there (the browser set is interix and scrapling; Settings → MCP may scope them apart).
    for (const server of spec.mcpServers) {
      let scope: McpServerPolicy
      try {
        scope = await mcp.read(server)
      } catch {
        // Unreadable policy: Blender (new, heavy) stays out; the others were always on before the policy existed.
        if (server !== "blender") return true
        continue
      }
      if (isOff(scope)) continue
      if (context.hub) return true
      if (scope.scope === "global" || (context.projectPath !== null && scope.projects.includes(context.projectPath))) return true
    }
    return false
  }

  async function update(patch: AgentToolsetsPatch): Promise<void> {
    const next = state()
    if (patch.guard) next.guard = agentSpendGuardSchema.parse(patch.guard)
    if (patch.defaults) next.defaults = agentStudioDefaultsSchema.parse(patch.defaults)
    for (const [key, value] of Object.entries(patch.policies ?? {})) {
      const id = key as AgentToolsetId
      const spec = AGENT_TOOLSETS[id]
      if (!spec || !value) continue
      const clean = agentToolsetPolicySchema.parse({ ...value, hub: spec.hubCapable && value.hub, projectPaths: [...new Set(value.projectPaths)] })
      next.policies[id] = clean
      if (spec.kind !== "mcp") continue
      const scope = !clean.enabled ? { scope: "projects" as const, projects: [] } : clean.projects === "all" ? { scope: "global" as const, projects: [] } : { scope: "projects" as const, projects: clean.projectPaths }
      for (const server of spec.mcpServers) await mcp.write(server, scope)
    }
    kv.set(AGENT_TOOLSETS_KV_KEY, JSON.stringify(next))
  }

  return { state, guard: () => state().guard, defaults: () => state().defaults, policy, decide, decideGora, update }
}
