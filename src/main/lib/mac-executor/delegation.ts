import type { KeyObject } from "node:crypto"
import {
  MAX_CLOCK_SKEW_MS,
  RejectionCode,
  delegationSchema,
  verifyRecord,
  type Delegation,
  type FileRoot,
  type InstallSpec,
  type Scope,
  type UiTarget,
} from "../../../shared/executor-protocol"
import type { ExecutorAuditInput, ExecutorAuditSink } from "./audit"
import { checkGrantDeadlineAt, sampleExecutorClock, type ExecutorClock, type ExecutorClockSample, type GrantDeadline } from "./clock"
import type { GrantSnapshot } from "./grant-store"

export interface EffectiveScope {
  readonly scopes: readonly Scope[]
  readonly fileRoots?: readonly FileRoot[]
  readonly uiTargets?: readonly UiTarget[]
  readonly install?: InstallSpec
}
export interface VerifiedDelegation {
  readonly delegation: Readonly<Delegation>
  readonly effectiveScope: EffectiveScope
  readonly deadline: GrantDeadline
  /** Always 1: a delegation narrows the grant itself and cannot be delegated further. */
  readonly depth: 1
}
export type DelegationResult = { ok: true; delegation: VerifiedDelegation } | { ok: false; code: RejectionCode.DELEGATION_INVALID }
export interface DelegationVerifier {
  get(grant: GrantSnapshot, delegationId: string): DelegationResult
}

interface DelegationVerifierOptions {
  clock: ExecutorClock
  serverId: string
  serverSigningPublicKey: KeyObject | string
  audit: Pick<ExecutorAuditSink, "record">
  onAuditError?(error: unknown): void
}

const INVALID: DelegationResult = Object.freeze({ ok: false, code: RejectionCode.DELEGATION_INVALID })
const auditId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/.test(value)

function freezeTree<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeTree(child)
    Object.freeze(value)
  }
  return value
}

function pathPrefix(parent: readonly string[], child: readonly string[]): boolean {
  return parent.length <= child.length && parent.every((part, index) => part === child[index])
}

function rootsNarrow(child: readonly FileRoot[], parent: readonly FileRoot[] | undefined): boolean {
  return child.every(root => parent?.some(allowed =>
    pathPrefix(allowed.path.split("/").filter(Boolean), root.path.split("/").filter(Boolean)) &&
    (allowed.mode === "rw" || root.mode === "ro"),
  ))
}

function targetsNarrow(child: readonly UiTarget[], parent: readonly UiTarget[] | undefined): boolean {
  return child.every(target => parent?.some(allowed => allowed.bundleId === target.bundleId))
}

/**
 * In-memory server delegations can only narrow locally approved authority, one
 * level deep: the grant's owner run delegates to one direct child; a child
 * cannot delegate again (the wire format has no parent delegation).
 */
export class LocalDelegationVerifier implements DelegationVerifier {
  readonly #options: DelegationVerifierOptions
  readonly #records = new Map<string, Map<string, VerifiedDelegation>>()
  readonly #nonces = new Set<string>()
  readonly #inactive = new WeakSet<VerifiedDelegation>()

  constructor(options: DelegationVerifierOptions) {
    this.#options = { ...options }
  }

  verify(input: unknown, grant: GrantSnapshot): DelegationResult {
    // Authenticate the exact JSON before schema parsing can clone or inspect it.
    if (!verifyRecord(input, this.#options.serverSigningPublicKey, this.#options.serverId)) return this.#reject(grant)
    const parsed = delegationSchema.safeParse(input)
    if (!parsed.success) return this.#reject(grant)
    const delegation = parsed.data
    let now: ExecutorClockSample
    try { now = sampleExecutorClock(this.#options.clock) } catch { return this.#reject(grant, delegation) }
    if (
      !this.#grantActive(grant, now) ||
      delegation.grantId !== grant.grant.grantId ||
      Math.abs(delegation.issuedAt - now.wallMs) > MAX_CLOCK_SKEW_MS ||
      this.#records.get(delegation.grantId)?.has(delegation.delegationId) ||
      this.#nonces.has(delegation.nonce) ||
      // The delegate must be a strict descendant of the grant's lineage root.
      delegation.agentPath.length <= grant.grant.lineageRoot.length ||
      !pathPrefix(grant.grant.lineageRoot, delegation.agentPath)
    ) return this.#reject(grant, delegation)

    const source = grant.grant
    if (
      delegation.deadlineAt > source.deadlineAt ||
      !delegation.scopes.every(scope => source.scopes.includes(scope)) ||
      (delegation.fileRoots !== undefined && !rootsNarrow(delegation.fileRoots, source.fileRoots)) ||
      (delegation.uiTargets !== undefined && !targetsNarrow(delegation.uiTargets, source.uiTargets))
    ) return this.#reject(grant, delegation)

    const wallDeadlineMs = Math.min(grant.wallDeadlineMs, delegation.deadlineAt)
    const narrowedMonotonicNs = now.monotonicNs + BigInt(Math.max(0, wallDeadlineMs - now.wallMs)) * 1_000_000n
    const deadline: GrantDeadline = {
      // Keep the approval anchor: fresh issue times cannot reset drift detection.
      approvedWallMs: grant.approvedWallMs,
      approvedMonotonicNs: grant.approvedMonotonicNs,
      wallDeadlineMs,
      monotonicDeadlineNs: narrowedMonotonicNs < grant.monotonicDeadlineNs ? narrowedMonotonicNs : grant.monotonicDeadlineNs,
    }
    if (!checkGrantDeadlineAt(deadline, now).ok) return this.#reject(grant, delegation)
    const verified = freezeTree({
      delegation,
      effectiveScope: {
        scopes: delegation.scopes,
        ...(delegation.fileRoots ?? source.fileRoots ? { fileRoots: delegation.fileRoots ?? source.fileRoots } : {}),
        ...(delegation.uiTargets ?? source.uiTargets ? { uiTargets: delegation.uiTargets ?? source.uiTargets } : {}),
        ...(source.install ? { install: source.install } : {}),
      },
      deadline,
      depth: 1 as const,
    })
    let records = this.#records.get(delegation.grantId)
    if (!records) this.#records.set(delegation.grantId, records = new Map())
    records.set(delegation.delegationId, verified)
    this.#nonces.add(delegation.nonce)
    this.#audit(grant, "delegation.accepted", delegation)
    return { ok: true, delegation: verified }
  }

  get(grant: GrantSnapshot, delegationId: string): DelegationResult {
    let now: ExecutorClockSample
    try { now = sampleExecutorClock(this.#options.clock) } catch { return INVALID }
    if (!this.#grantActive(grant, now)) return INVALID
    const delegation = this.#lookup(grant, delegationId, now)
    return delegation ? { ok: true, delegation } : INVALID
  }

  #grantActive(grant: GrantSnapshot, now: ExecutorClockSample): boolean {
    return grant.state === "active" && grant.grant.serverId === this.#options.serverId && checkGrantDeadlineAt(grant, now).ok
  }

  #lookup(grant: GrantSnapshot, id: string, now: ExecutorClockSample): VerifiedDelegation | undefined {
    const record = this.#records.get(grant.grant.grantId)?.get(id)
    if (!record || this.#inactive.has(record)) return undefined
    if (!checkGrantDeadlineAt(record.deadline, now).ok) {
      // Once observed expired/inconsistent, a wall rollback cannot revive it.
      this.#inactive.add(record)
      return undefined
    }
    return record
  }

  #reject(grant: GrantSnapshot, delegation?: Delegation): DelegationResult {
    this.#audit(grant, "delegation.rejected", delegation)
    return INVALID
  }

  #audit(grant: GrantSnapshot, event: "delegation.accepted" | "delegation.rejected", delegation?: Delegation): void {
    const source = grant.grant
    // Protocol identifiers are broader than audit labels; filter instead of
    // rejecting valid authority or leaking arbitrary identifier text to the log.
    const input: ExecutorAuditInput = {
      event,
      serverId: auditId(source.serverId) ? source.serverId : "unknown",
      deviceId: auditId(source.deviceId) ? source.deviceId : "unknown",
      profileId: auditId(source.profileId) ? source.profileId : "unknown",
      ...(event === "delegation.rejected" ? { reasonCode: RejectionCode.DELEGATION_INVALID } : {}),
    }
    for (const key of ["grantId", "requestId", "approvalId", "taskId", "runId", "chatId"] as const) {
      if (auditId(source[key])) input[key] = source[key]
    }
    if (auditId(delegation?.delegationId)) input.delegationId = delegation.delegationId
    const failed = (error: unknown) => {
      try { this.#options.onAuditError?.(error) } catch { /* Observers cannot change authority. */ }
    }
    // Dispatch synchronously, without awaiting I/O or letting sink failures
    // change a decision. The observer can surface real persistence failures.
    try { void this.#options.audit.record(input).catch(failed) } catch (error) { failed(error) }
  }
}
