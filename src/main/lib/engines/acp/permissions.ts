/**
 * The permission policy of an ACP turn, one layer in front of the approval an
 * agent's `session/request_permission` gets. Until now every tool permission
 * was approved; the policy decides first, per agent and per Gora mode:
 *
 *  - plan mode is read-only. When the agent has a mode that is (OpenCode
 *    `plan`, Antigravity `plan`), Gora selects it (modes.ts) and the agent
 *    refuses the edits itself; the policy still denies the kinds that change
 *    files (edit, delete, move) as a second line. When the agent has no such
 *    mode, the policy also denies commands (`execute`): the only read-only
 *    guarantee left is Gora's own;
 *  - in agent mode everything the agent asks for is allowed (the owner's
 *    secret guard and plugin hooks run after this, as before).
 *
 * «Always» options are never chosen: the decision is made again for each
 * request, so a rule the owner changes applies at once.
 */
import type { AcpAgentSpec } from "../../../../shared/acp-agent-spec"

/** ACP tool kinds (`tool_call.kind`). */
export type AcpToolKind = "read" | "edit" | "delete" | "move" | "search" | "execute" | "think" | "fetch" | "switch_mode" | "other"

export interface AcpPermissionPolicy {
  mode: "plan" | "agent"
  /** The agent's own read-only mode is on (modes.ts selected it). */
  agentReadOnly: boolean
  /** Kinds refused regardless (from the spec). */
  denyKinds?: readonly string[]
}

const CHANGES_FILES: readonly string[] = ["edit", "delete", "move"]

/** The tool kinds the policy refuses. */
export function deniedKinds(policy: AcpPermissionPolicy): readonly string[] {
  const denied = new Set<string>(policy.denyKinds ?? [])
  if (policy.mode === "plan") {
    for (const kind of CHANGES_FILES) denied.add(kind)
    // Without the agent's own read-only mode a command could change anything.
    if (!policy.agentReadOnly) denied.add("execute")
  }
  return [...denied]
}

export interface PolicyDecision {
  allow: boolean
  reason: string | null
}

/** Decide one tool permission (`kind` is the ACP tool kind of the request's tool call; unknown kinds count as `other`). */
export function decideToolPermission(policy: AcpPermissionPolicy | null | undefined, kind: string | null | undefined): PolicyDecision {
  if (!policy) return { allow: true, reason: null }
  const normalized = (kind || "other").toLowerCase()
  if (deniedKinds(policy).includes(normalized)) {
    return { allow: false, reason: policy.mode === "plan" ? `${normalized} is not allowed in plan mode` : `${normalized} is not allowed for this agent` }
  }
  return { allow: true, reason: null }
}

/** The policy for a turn of an agent in a Gora mode. */
export function permissionPolicyFor(spec: AcpAgentSpec | null, mode: "plan" | "agent" | undefined, agentReadOnly: boolean): AcpPermissionPolicy {
  return { mode: mode === "plan" ? "plan" : "agent", agentReadOnly, denyKinds: spec?.denyKinds }
}
