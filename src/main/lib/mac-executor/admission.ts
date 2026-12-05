import { posix } from "node:path"
import {
  ExecutorReplayGuard, RejectionCode, commandEnvelopeSchema, isBroadScope, isStandingGrant,
  operationArgsSchemas, operationSchema, scopeSchema, type CommandEnvelope,
} from "../../../shared/executor-protocol"
import type { ExecutorAuditInput, ExecutorAuditSink } from "./audit"
import { checkGrantDeadline, type ExecutorClock, type GrantDeadline } from "./clock"
import type { DelegationVerifier, EffectiveScope } from "./delegation"
import type { GrantStore } from "./grant-store"
import { isVaultQuiescent, type VaultGate } from "./vault-gate"

/** Identity and paths supplied by the authenticated, local connection, never command args. */
export interface AdmissionSession {
  sessionId: string
  serverId: string
  deviceId: string
  profileId: string
  homeDirectory: string
}

export interface PermissionProbe {
  /** Non-prompting, local observation only. Unknown/unavailable must return false. */
  check(command: CommandEnvelope, effectiveScope: EffectiveScope): boolean
}

export interface AdmissionContext {
  session: AdmissionSession
  clock: ExecutorClock
  grantStore: GrantStore
  delegations: DelegationVerifier
  vaultGate: VaultGate
  permissions: PermissionProbe
  audit: Pick<ExecutorAuditSink, "record">
  onAuditError?(error: unknown): void
}

export type AdmissionResult =
  | { ok: true; effectiveScope: EffectiveScope; deadline: GrantDeadline }
  | { ok: false; code: RejectionCode }

const auditId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/.test(value)

function recordDecision(command: CommandEnvelope, context: AdmissionContext, result: AdmissionResult): void {
  // All labels are fixed or validated identifiers; the audit module alone hashes args.
  const input: ExecutorAuditInput = {
    event: result.ok ? "cmd.admitted" : "cmd.rejected",
    serverId: auditId(context.session.serverId) ? context.session.serverId : "unknown",
    deviceId: auditId(context.session.deviceId) ? context.session.deviceId : "unknown",
    profileId: auditId(context.session.profileId) ? context.session.profileId : "unknown",
    decision: result.ok ? "admitted" : "rejected",
    ...(!result.ok ? { reasonCode: result.code } : {}),
  }
  for (const key of ["commandId", "grantId", "delegationId", "taskId", "runId"] as const) {
    if (auditId(command?.[key])) input[key] = command[key]
  }
  if (Array.isArray(command?.agentPath) && command.agentPath.length <= 8 && command.agentPath.every(auditId)) input.agentPath = [...command.agentPath]
  if (scopeSchema.safeParse(command?.scope).success) input.scope = command.scope
  if (operationSchema.safeParse(command?.op).success) input.commandClass = command.op
  input.args = command?.args
  const failed = (error: unknown) => {
    try { context.onAuditError?.(error) } catch { /* Observers cannot reopen admission. */ }
  }
  try { void context.audit.record(input).catch(failed) } catch (error) { failed(error) }
}

function inside(path: string, root: string): boolean {
  const normalized = posix.normalize(root)
  return path === normalized || path.startsWith(normalized === "/" ? "/" : `${normalized.replace(/\/$/, "")}/`)
}

function freezeTree<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeTree(child)
    Object.freeze(value)
  }
  return value
}

function capabilityRejection(command: CommandEnvelope, scope: EffectiveScope): RejectionCode | undefined {
  if (command.op.startsWith("files.")) {
    const args = command.args as { path?: string; from?: string; to?: string }
    const paths = command.op === "files.move" ? [args.from!, args.to!] : [args.path!]
    const write = !["files.list", "files.stat", "files.read"].includes(command.op)
    for (const path of paths) {
      // Lexical admission only. The file capability must still resolve every
      // symlink and exclude local userData/vault paths immediately before I/O.
      if (/(?:^|\/)\.(?:ssh|gnupg)(?:\/|$)|(?:^|\/)Library\/(?:Keychains|LaunchAgents|LaunchDaemons)(?:\/|$)/.test(path) ||
        !scope.fileRoots?.some((root) => inside(posix.normalize(path), root.path) && (!write || root.mode === "rw"))) {
        return RejectionCode.PATH_OUTSIDE_ROOTS
      }
    }
  }
  if (command.op.startsWith("ui.")) {
    const bundleId = (command.args as { bundleId?: string }).bundleId
    if ((command.scope === "ui.app" || scope.uiTargets !== undefined) &&
      !scope.uiTargets?.some((target) => target.bundleId === bundleId)) return RejectionCode.TARGET_NOT_ALLOWED
  }
  if (command.op === "install.run" && !scope.install) return RejectionCode.INSTALL_IDENTITY_MISMATCH
  return undefined
}

/**
 * Synchronous §4.2 checks over an already decoded JSON command. No OS work or
 * prompting occurs here. Replay commits only after every check; each decision
 * is dispatched to audit.ts (async sink failures go to onAuditError).
 * The dispatcher must execute this same checked payload, without editing it.
 */
export function admit(command: CommandEnvelope, context: AdmissionContext): AdmissionResult {
  const finish = (result: AdmissionResult): AdmissionResult => {
    recordDecision(command, context, result)
    return result
  }
  const reject = (code: RejectionCode) => finish({ ok: false, code })
  // No INVALID_COMMAND code exists in v1. Schema-invalid commands fail closed
  // as SCOPE_DENIED; op/args refinements deliberately occur at their later row.
  if (command?.version !== 1 || command?.kind !== "cmd") return reject(RejectionCode.SCOPE_DENIED)

  const storedReplay = context.grantStore.checkCommandReplay(command, { evaluate: false, sessionId: context.session.sessionId })
  // Reuse the shared validator even when no grant exists; TTL/session failures
  // precede NO_GRANT. Never create authority from command-supplied records.
  const earlyReplay = !storedReplay.ok && storedReplay.code === RejectionCode.NO_GRANT
    ? new ExecutorReplayGuard({ now: () => context.clock.wallNow(), currentSessionId: context.session.sessionId }).check(command)
    : storedReplay
  if (!earlyReplay.ok) return reject(earlyReplay.code)

  const snapshot = context.grantStore.peek(command.grantId)
  if (!snapshot) return reject(RejectionCode.NO_GRANT)
  if (snapshot.state === "suspended") return reject(RejectionCode.GRANT_SUSPENDED)
  if (snapshot.state === "ended") {
    const status = context.grantStore.getStatus(command.grantId)
    if (!status.ok) return reject(status.code)
  }
  const grant = snapshot.grant
  if (grant.deviceId !== context.session.deviceId) return reject(RejectionCode.WRONG_DEVICE)
  if (grant.serverId !== context.session.serverId || grant.profileId !== context.session.profileId) return reject(RejectionCode.WRONG_SERVER)

  let effectiveScope: EffectiveScope = {
    scopes: grant.scopes,
    ...(grant.fileRoots ? { fileRoots: grant.fileRoots } : {}),
    ...(grant.uiTargets ? { uiTargets: grant.uiTargets } : {}),
    ...(grant.install ? { install: grant.install } : {}),
  }
  let deadline: GrantDeadline = snapshot
  let delegatedPath: readonly string[] | undefined
  if (command.delegationId !== undefined) {
    const verified = context.delegations.get(snapshot, command.delegationId)
    if (!verified.ok) return reject(RejectionCode.DELEGATION_INVALID)
    effectiveScope = verified.delegation.effectiveScope
    deadline = verified.delegation.deadline
    delegatedPath = verified.delegation.delegation.agentPath
  }
  // A standing grant was confirmed once by the owner for this paired server,
  // profile and Mac, not for one run: any run of that owner may use it, so the
  // run/lineage binding is skipped. Delegations keep their exact path.
  const standing = isStandingGrant(grant)
  if (!Array.isArray(command.agentPath) || (!standing && (command.agentPath.length < grant.lineageRoot.length ||
    !grant.lineageRoot.every((id, index) => command.agentPath[index] === id))) ||
    (delegatedPath && (command.agentPath.length !== delegatedPath.length || !delegatedPath.every((id, index) => command.agentPath[index] === id)))) {
    return reject(RejectionCode.LINEAGE_DENIED)
  }
  if (!standing && (command.taskId !== grant.taskId || command.runId !== grant.runId)) return reject(RejectionCode.WRONG_TASK)
  if (!grant.scopes.includes(command.scope) || !effectiveScope.scopes.includes(command.scope)) return reject(RejectionCode.SCOPE_DENIED)

  const parsed = commandEnvelopeSchema.safeParse(command)
  if (!parsed.success) return reject(RejectionCode.SCOPE_DENIED)
  // The shared args refinement validates but does not replace z.unknown().
  // Use the op schema's detached parsed args for all probes below.
  const checked = freezeTree({ ...parsed.data, args: operationArgsSchemas[command.op].parse(command.args) } as CommandEnvelope)
  if (command.scope === "computer.full" && effectiveScope.fileRoots === undefined) {
    const home = context.session.homeDirectory
    if (!home?.startsWith("/") || home === "/" || home.includes("\0") || home.split("/").some((part) => part === "." || part === "..")) return reject(RejectionCode.PATH_OUTSIDE_ROOTS)
    effectiveScope = { ...effectiveScope, fileRoots: [{ path: home, mode: "rw" }] }
  }
  freezeTree(effectiveScope)
  const capability = capabilityRejection(checked, effectiveScope)
  if (capability) return reject(capability)

  // Only now evaluate local grant clocks/liveness and their lifecycle effects.
  const status = context.grantStore.getStatus(command.grantId)
  if (!status.ok) return reject(status.code)
  const deadlineStatus = checkGrantDeadline(deadline, context.clock)
  if (!deadlineStatus.ok) return reject(command.delegationId ? RejectionCode.DELEGATION_INVALID : RejectionCode[deadlineStatus.code])

  if (isBroadScope(command.scope)) {
    try {
      if (!isVaultQuiescent(context.vaultGate.state())) return reject(RejectionCode.VAULT_UNLOCKED)
    } catch { return reject(RejectionCode.VAULT_UNLOCKED) }
  }
  try {
    if (context.permissions.check(checked, effectiveScope) !== true) return reject(RejectionCode.PERMISSION_MISSING)
  } catch { return reject(RejectionCode.PERMISSION_MISSING) }

  // Trusted probes can synchronously change local authority or advance clocks.
  const finalDeadline = checkGrantDeadline(deadline, context.clock)
  if (!finalDeadline.ok) {
    const current = context.grantStore.getStatus(command.grantId)
    return reject(!current.ok ? current.code : RejectionCode.DELEGATION_INVALID)
  }
  const accepted = context.grantStore.acceptCommandReplay(command)
  if (!accepted.ok) return reject(accepted.code)
  return finish({
    ok: true,
    effectiveScope: Object.freeze(effectiveScope),
    deadline: Object.freeze({
      approvedWallMs: deadline.approvedWallMs, approvedMonotonicNs: deadline.approvedMonotonicNs,
      wallDeadlineMs: deadline.wallDeadlineMs, monotonicDeadlineNs: deadline.monotonicDeadlineNs,
    }),
  })
}
