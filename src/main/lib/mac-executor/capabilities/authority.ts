import { RejectionCode, isStandingGrant, type CommandEnvelope, type Grant } from "../../../../shared/executor-protocol"
import type { EffectiveScope, DelegationVerifier } from "../delegation"
import type { GrantStore } from "../grant-store"

/** Run/lineage binding. A standing grant belongs to the paired owner, not one
 * run, so any run may use it (a delegation still pins its exact path). */
export function runBindingRejection(grant: Pick<Grant, "taskId" | "runId" | "lineageRoot" | "approvalKind" | "endsWithTask">, command: Pick<CommandEnvelope, "taskId" | "runId" | "agentPath">): RejectionCode | undefined {
  if (isStandingGrant(grant)) return Array.isArray(command.agentPath) && command.agentPath.length > 0 ? undefined : RejectionCode.LINEAGE_DENIED
  if (grant.taskId !== command.taskId || grant.runId !== command.runId) return RejectionCode.WRONG_TASK
  if (!grant.lineageRoot.every((id, i) => command.agentPath[i] === id)) return RejectionCode.LINEAGE_DENIED
  return undefined
}

export function checkCapabilityAuthority(grants: Pick<GrantStore, "getStatus">, command: CommandEnvelope, scope: EffectiveScope, delegations?: DelegationVerifier): string | undefined {
  const status = grants.getStatus(command.grantId)
  if (!status.ok) return status.code
  const { grant, sessionId } = status.grant
  if (sessionId !== command.sessionId) return RejectionCode.STALE_SESSION
  const binding = runBindingRejection(grant, command)
  if (binding) return binding
  if (!grant.scopes.includes(command.scope) || !scope.scopes.includes(command.scope)) return RejectionCode.SCOPE_DENIED
  if (command.delegationId) {
    const delegated = delegations?.get(status.grant, command.delegationId)
    if (!delegated?.ok || !delegated.delegation.effectiveScope.scopes.includes(command.scope) || delegated.delegation.delegation.agentPath.length !== command.agentPath.length || !delegated.delegation.delegation.agentPath.every((id, i) => command.agentPath[i] === id)) return RejectionCode.DELEGATION_INVALID
  }
  return undefined
}
