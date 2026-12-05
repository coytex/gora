import { RejectionCode, type CommandEnvelope, type Grant } from "../../../../shared/executor-protocol"
import type { ExecutorAuditSink } from "../audit"

/** Payloads and even their digests are deliberately absent. Typed text, URLs,
 * AX contents, browser selectors and screen bytes never reach this boundary. */
export async function auditCapabilityOutcome(audit: Pick<ExecutorAuditSink, "record"> | undefined, grant: Readonly<Grant> | undefined, command: CommandEnvelope, result: { ok: boolean; code?: string }, durationMs: number): Promise<void> {
  if (!audit || !grant) return
  const cancelled = !result.ok && ["ABORTED", "OWNER_HANDOFF", "GRANT_REVOKED", "GRANT_SUSPENDED", "GRANT_EXPIRED", "GRANT_COMPLETED"].includes(result.code ?? "")
  try {
    await audit.record({ event: result.ok ? "cmd.completed" : cancelled ? "cmd.cancelled" : "cmd.failed", serverId: grant.serverId, deviceId: grant.deviceId, profileId: grant.profileId, grantId: grant.grantId, taskId: command.taskId, runId: command.runId, chatId: grant.chatId, commandId: command.commandId, agentPath: [...command.agentPath], scope: command.scope, commandClass: command.op, outcome: result.ok ? "success" : cancelled ? "cancelled" : "error", ...(Object.values(RejectionCode).includes(result.code as RejectionCode) ? { reasonCode: result.code as RejectionCode } : {}), durationMs: Math.max(0, durationMs) })
  } catch { /* Audit failure cannot reopen command authority. */ }
}
