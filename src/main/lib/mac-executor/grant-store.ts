import {
  ExecutorReplayGuard,
  RejectionCode,
  grantSchema,
  isBroadScope,
  isStandingGrant,
  sessionIdSchema,
  type Grant,
  type ReplayCheckResult,
  type ReplayCommand,
} from "../../../shared/executor-protocol"
import {
  checkGrantDeadlineAt,
  createExecutorClock,
  createGrantDeadline,
  elapsedExecutorMs,
  sampleExecutorClock,
  type ExecutorClock,
  type ExecutorClockSample,
  type GrantDeadline,
} from "./clock"

const LIVENESS_GRACE_MS = 20_000
const SUSPENDED_CAP_MS = 300_000
const CLOCK_TICK_MS = 1_000

export type GrantEndReason =
  | "EXPIRED"
  | "REVOKED"
  | "COMPLETED"
  | "DISCONNECTED"
  | "RESTART"
  | "CLOCK_INCONSISTENT"
export type GrantState = "active" | "suspended" | "ended"
export type OwnedWorkKind =
  | "process-group"
  | "ui-session"
  | "stream"
  | "transfer"
  | "browser-session"
  | "os-owned"
export type OwnedWorkStopReason = GrantEndReason | "SUSPENDED"
export interface OwnedWorkStopResult {
  outcome: "ABORTED" | "UNKNOWN_OUTCOME" | "UNCANCELLABLE"
  identity?: string
}
export interface OwnedWork {
  id: string
  kind: OwnedWorkKind
  stop(context: {
    grantId: string
    reason: OwnedWorkStopReason
  }): void | OwnedWorkStopResult | Promise<void | OwnedWorkStopResult>
}
export interface OwnedWorkStopReport extends OwnedWorkStopResult {
  grantId: string
  workId: string
  kind: OwnedWorkKind
  reason: OwnedWorkStopReason
}

/** UI/audit history only; no grant, scope, signature or live deadline is stored. */
export interface GrantTombstone {
  grantId: string
  requestId: string
  approvalId: string
  serverId: string
  deviceId: string
  profileId: string
  taskId: string
  runId: string
  chatId: string
  endedAt: number
  endReason: GrantEndReason
}
export interface GrantTombstonePersistence {
  load(): readonly GrantTombstone[]
  save(tombstones: readonly GrantTombstone[]): void | Promise<void>
}
export interface UnresolvedExecutorCleanup { grantId: string; workId: string; pending: boolean }
export interface ExecutorCleanupPersistence { load(): readonly UnresolvedExecutorCleanup[]; save(records: readonly UnresolvedExecutorCleanup[]): void | Promise<void> }
export interface GrantLifecycleAudit {
  event: "grant.issued" | "grant.suspended" | "grant.resumed" | "grant.ended"
  serverId: string
  deviceId: string
  profileId: string
  requestId: string
  grantId: string
  approvalId: string
  taskId: string
  runId: string
  chatId: string
  endReason?: GrantEndReason
}
export interface GrantSnapshot extends GrantDeadline {
  readonly grant: Readonly<Grant>
  readonly state: GrantState
  readonly sessionId: string
  readonly remainingMs: number
  readonly suspendedMs: number
  readonly sequenceHigh: number
  readonly seenCommandCount: number
  readonly ownedWorkCount: number
  readonly endReason?: GrantEndReason
}
export type GrantStatus =
  | { ok: true; grant: GrantSnapshot }
  | { ok: false; code: RejectionCode }

interface GrantEntry {
  grant: Grant
  deadline: GrantDeadline
  state: GrantState
  sessionId: string
  usedSessions: Set<string>
  replay: ExecutorReplayGuard
  lastAuthenticated: ExecutorClockSample
  suspendedAt?: ExecutorClockSample
  suspendedMs: number
  stopAfter?: ExecutorClockSample
  owned: Map<string, OwnedWork>
  endReason?: GrantEndReason
}

function freezeTree<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeTree(child)
    Object.freeze(value)
  }
  return value
}

export interface GrantStoreOptions {
  clock?: ExecutorClock
  tombstones?: GrantTombstonePersistence
  cleanup?: ExecutorCleanupPersistence
  audit?(event: GrantLifecycleAudit): void | Promise<unknown>
  onEnded?(grant: GrantSnapshot): void | Promise<unknown>
  onCleanup?(report: OwnedWorkStopReport): void | Promise<unknown>
  onError?(error: unknown): void
  /** The production default owns an earlier-deadline timeout and 1 s clock tick. */
  autoStartTimers?: boolean
}

/** Only approve() creates authority. The constructor can restore tombstones only. */
export class GrantStore {
  readonly #clock: ExecutorClock
  readonly #options: GrantStoreOptions
  readonly #entries = new Map<string, GrantEntry>()
  readonly #tombstones = new Map<string, GrantTombstone>()
  readonly #pending = new Set<Promise<void>>()
  readonly #unsafeCleanup = new Map<string, { grantId: string; workId: string; pending: boolean }>()
  #persistenceQueue = Promise.resolve()
  #deadlineTimer: ReturnType<typeof setTimeout> | undefined
  #tickTimer: ReturnType<typeof setTimeout> | undefined
  #closed = false

  constructor(options: GrantStoreOptions = {}) {
    this.#options = options
    this.#clock = options.clock ?? createExecutorClock()
    for (const record of options.cleanup?.load() ?? []) this.#unsafeCleanup.set(`${record.grantId}\0${record.workId}`, { grantId: record.grantId, workId: record.workId, pending: false })
    for (const tombstone of options.tombstones?.load() ?? []) {
      // Select the history fields explicitly: persisted input can never restore
      // active state, deadlines, ownership, replay state, or capabilities.
      const {
        grantId, requestId, approvalId, serverId, deviceId, profileId,
        taskId, runId, chatId, endedAt, endReason,
      } = tombstone
      this.#tombstones.set(grantId, freezeTree({
        grantId, requestId, approvalId, serverId, deviceId, profileId,
        taskId, runId, chatId, endedAt, endReason,
      }))
    }
  }

  /** Called by the trusted local approval broker, never by the command wire. */
  approve(input: Grant, sessionId: string): GrantSnapshot {
    if (this.#closed) throw new Error("Executor grant store is closed")
    const grant = freezeTree(grantSchema.parse(input))
    sessionIdSchema.parse(sessionId)
    if (this.#entries.has(grant.grantId) || this.#tombstones.has(grant.grantId)) {
      throw new Error("Executor grant id has already been used")
    }
    const deadline = createGrantDeadline(this.#clock, grant.durationMs)
    const approved = {
      wallMs: deadline.approvedWallMs,
      monotonicNs: deadline.approvedMonotonicNs,
    }
    const entry: GrantEntry = {
      grant, deadline, state: "active", sessionId,
      usedSessions: new Set([sessionId]),
      replay: new ExecutorReplayGuard({ now: () => this.#clock.wallNow(), currentSessionId: sessionId }),
      lastAuthenticated: approved,
      suspendedMs: 0,
      owned: new Map(),
    }
    this.#entries.set(grant.grantId, entry)
    this.#audit(entry, "grant.issued")
    this.#scheduleTimers()
    return this.#snapshot(entry, approved)
  }

  get(grantId: string): GrantSnapshot | undefined {
    const entry = this.#entries.get(grantId)
    if (!entry) return undefined
    this.#evaluate(entry)
    this.#scheduleTimers()
    return this.#snapshot(entry)
  }

  /** Read-only admission view: defer deadline/liveness effects until §4.2's deadline row. */
  peek(grantId: string): GrantSnapshot | undefined {
    const entry = this.#entries.get(grantId)
    return entry ? this.#snapshot(entry) : undefined
  }

  getStatus(grantId: string): GrantStatus {
    const grant = this.get(grantId)
    if (!grant) return { ok: false, code: RejectionCode.NO_GRANT }
    if (grant.state === "suspended") return { ok: false, code: RejectionCode.GRANT_SUSPENDED }
    if (grant.state === "active") return { ok: true, grant }
    const codes: Record<GrantEndReason, RejectionCode> = {
      EXPIRED: RejectionCode.GRANT_EXPIRED,
      REVOKED: RejectionCode.GRANT_REVOKED,
      COMPLETED: RejectionCode.GRANT_COMPLETED,
      DISCONNECTED: RejectionCode.NO_GRANT,
      RESTART: RejectionCode.NO_GRANT,
      CLOCK_INCONSISTENT: RejectionCode.CLOCK_INCONSISTENT,
    }
    return { ok: false, code: codes[grant.endReason!] }
  }

  /** Call only after the rest of the admission pipeline has accepted the command. */
  acceptCommandReplay(command: ReplayCommand): ReplayCheckResult {
    const status = this.getStatus(command.grantId)
    if (!status.ok) return status
    return this.#entries.get(command.grantId)!.replay.accept(command)
  }

  checkCommandReplay(command: ReplayCommand, options: { evaluate?: boolean; sessionId?: string } = {}): ReplayCheckResult {
    if (options.evaluate !== false) {
      const status = this.getStatus(command.grantId)
      if (!status.ok) return status
    }
    const entry = this.#entries.get(command.grantId)
    return entry ? entry.replay.check(command, this.#clock.wallNow(), options.sessionId) : { ok: false, code: RejectionCode.NO_GRANT }
  }

  authenticatedFrame(sessionId: string): void {
    // Check the old receive time before recording this one: a delayed frame
    // cannot erase a grace-period expiry while the event loop was blocked.
    this.tick()
    const now = sampleExecutorClock(this.#clock)
    for (const entry of this.#entries.values()) {
      if (entry.state === "active" && entry.sessionId === sessionId) {
        entry.lastAuthenticated = now
      }
    }
    this.#scheduleTimers()
  }

  socketClosed(sessionId: string, options: { serverInitiated?: boolean } = {}): void {
    for (const entry of this.#entries.values()) {
      if (entry.state === "active" && entry.sessionId === sessionId) {
        this.suspend(entry.grant.grantId, {
          cause: options.serverInitiated ? "server-close" : "socket-close",
        })
      }
    }
  }

  suspend(
    grantId: string,
    options: { cause: "socket-close" | "server-close" | "heartbeat" | "sleep" },
  ): GrantStatus {
    const entry = this.#entries.get(grantId)
    if (!entry) return { ok: false, code: RejectionCode.NO_GRANT }
    this.#evaluate(entry)
    if (entry.state !== "active") return this.getStatus(grantId)
    const now = sampleExecutorClock(this.#clock)
    this.#suspend(entry, now, options.cause)
    this.#scheduleTimers()
    return this.getStatus(grantId)
  }

  suspendForSleep(): void {
    for (const entry of this.#entries.values()) {
      if (entry.state === "active") this.suspend(entry.grant.grantId, { cause: "sleep" })
    }
  }

  /** Wake never authorises access; only grant.resume on a fresh session does. */
  wake(): void {
    this.tick()
  }

  resume(grantId: string, sessionId: string): GrantStatus {
    const entry = this.#entries.get(grantId)
    if (!entry) return { ok: false, code: RejectionCode.NO_GRANT }
    this.#evaluate(entry)
    if (entry.state === "ended") return this.getStatus(grantId)
    if (!sessionIdSchema.safeParse(sessionId).success || entry.usedSessions.has(sessionId)) {
      return { ok: false, code: RejectionCode.STALE_SESSION }
    }
    if (entry.state !== "suspended") return { ok: false, code: RejectionCode.STALE_SESSION }
    // A reconnect before grace ends must still discard old in-flight work.
    // There is deliberately no queue or continuation callback to replay it.
    this.#stopOwned(entry, "SUSPENDED")
    // Stop/audit observers may synchronously revoke, reconnect, or advance a
    // clock. Never reopen an ended grant or use a sample from before cleanup.
    const afterCleanup = this.getStatus(grantId)
    if (afterCleanup.ok) return { ok: false, code: RejectionCode.STALE_SESSION }
    if (afterCleanup.code !== RejectionCode.GRANT_SUSPENDED) return afterCleanup
    const now = sampleExecutorClock(this.#clock)
    entry.suspendedMs += elapsedExecutorMs(entry.suspendedAt!, now)
    entry.suspendedAt = undefined
    entry.stopAfter = undefined
    entry.state = "active"
    entry.sessionId = sessionId
    entry.usedSessions.add(sessionId)
    entry.replay.setSession(sessionId)
    entry.lastAuthenticated = now
    this.#audit(entry, "grant.resumed")
    this.#scheduleTimers()
    return this.getStatus(grantId)
  }

  registerOwnedWork(grantId: string, work: OwnedWork): () => void {
    const status = this.getStatus(grantId)
    if (!status.ok) throw new Error(status.code)
    const entry = this.#entries.get(grantId)!
    if (!work.id || entry.owned.has(work.id)) throw new Error("Duplicate or empty owned-work id")
    // Copy metadata/callback so callers cannot swap out a registered stop action.
    const registered = Object.freeze({ id: work.id, kind: work.kind, stop: work.stop })
    entry.owned.set(work.id, registered)
    return () => {
      if (entry.owned.get(registered.id) === registered) entry.owned.delete(registered.id)
    }
  }

  revoke(grantId: string): GrantSnapshot | undefined {
    return this.end(grantId, "REVOKED")
  }

  end(grantId: string, reason: GrantEndReason): GrantSnapshot | undefined {
    const entry = this.#entries.get(grantId)
    if (!entry) return undefined
    if (entry.state !== "ended") this.#end(entry, reason)
    this.#scheduleTimers()
    return this.#snapshot(entry)
  }

  taskCompleted(grantId: string, runId: string): GrantStatus {
    const entry = this.#entries.get(grantId)
    if (!entry) return { ok: false, code: RejectionCode.NO_GRANT }
    this.#evaluate(entry)
    if (entry.grant.runId !== runId) return { ok: false, code: RejectionCode.WRONG_TASK }
    if (entry.state !== "ended" && entry.grant.endsWithTask) this.end(grantId, "COMPLETED")
    return this.getStatus(grantId)
  }

  tick(): void {
    for (const entry of this.#entries.values()) this.#evaluate(entry)
    this.#scheduleTimers()
  }

  listTombstones(): readonly GrantTombstone[] {
    return Object.freeze([...this.#tombstones.values()])
  }

  /** Main-owned status only; callers must project views before renderer IPC. */
  snapshots(): readonly GrantSnapshot[] {
    this.tick()
    return [...this.#entries.values()].map(entry => this.#snapshot(entry))
  }

  /** Admission revocation precedes async process termination. Vault reads may
   * resume only after known broad work is actually quiescent. Unknown external
   * native effects remain blocked until the owning capability observes Done. */
  broadControlQuiescent(options: { ignoreStanding?: boolean } = {}): boolean {
    this.tick()
    return ![...this.#entries.values()].some(entry => entry.state !== "ended" && entry.grant.scopes.some(isBroadScope) && !(options.ignoreStanding && isStandingGrant(entry.grant))) && this.#unsafeCleanup.size === 0
  }

  /** Stop the grant's running work without ending the grant. Used when the
   * owner pauses standing access for the private vault: admission is closed by
   * the vault gate first, then known broad work is stopped and tracked as
   * unresolved cleanup until it reports ABORTED. */
  interruptOwnedWork(grantId: string): void {
    const entry = this.#entries.get(grantId)
    if (!entry || entry.state === "ended") return
    this.#stopOwned(entry, "SUSPENDED")
  }

  confirmOwnedWorkQuiescent(grantId: string, workId: string): void {
    const key = `${grantId}\0${workId}`, unresolved = this.#unsafeCleanup.get(key)
    if (unresolved && !unresolved.pending) { this.#unsafeCleanup.delete(key); this.#persistCleanup() }
  }
  unresolvedCleanup(): readonly UnresolvedExecutorCleanup[] { return [...this.#unsafeCleanup.values()].map(record => ({ ...record })) }

  /** App quit/module restart: stop work and persist history, never live grants. */
  close(): void {
    if (this.#closed) return
    this.#closed = true
    for (const entry of this.#entries.values()) {
      if (entry.state !== "ended") this.#end(entry, "RESTART")
    }
    this.#clearTimers()
  }

  async whenIdle(): Promise<void> {
    while (this.#pending.size) await Promise.all([...this.#pending])
  }

  #evaluate(entry: GrantEntry): void {
    if (entry.state === "ended") return
    let now: ExecutorClockSample
    try {
      now = sampleExecutorClock(this.#clock)
    } catch {
      this.#end(entry, "CLOCK_INCONSISTENT")
      return
    }
    const deadline = checkGrantDeadlineAt(entry.deadline, now)
    if (!deadline.ok) {
      this.#end(entry, deadline.code === "GRANT_EXPIRED" ? "EXPIRED" : "CLOCK_INCONSISTENT", now)
      return
    }
    if (entry.state === "active" && elapsedExecutorMs(entry.lastAuthenticated, now) >= LIVENESS_GRACE_MS) {
      this.#suspend(entry, now, "heartbeat")
    }
    if (entry.state === "suspended") {
      if (entry.suspendedMs + elapsedExecutorMs(entry.suspendedAt!, now) >= SUSPENDED_CAP_MS) {
        this.#end(entry, "DISCONNECTED", now)
      } else if (entry.stopAfter && elapsedExecutorMs(entry.stopAfter, now) >= LIVENESS_GRACE_MS) {
        entry.stopAfter = undefined
        this.#stopOwned(entry, "SUSPENDED")
      }
    }
  }

  #suspend(
    entry: GrantEntry,
    now: ExecutorClockSample,
    cause: "socket-close" | "server-close" | "heartbeat" | "sleep",
  ): void {
    entry.state = "suspended"
    const suspendedAt = cause === "heartbeat" ? entry.lastAuthenticated : now
    entry.suspendedAt = suspendedAt
    // Count grace from the last authenticated frame, never from socket-close
    // detection. Sleep/server close stop earlier, which is within that bound.
    entry.stopAfter = entry.lastAuthenticated
    this.#audit(entry, "grant.suspended")
    // A trusted observer may have ended/resumed it while recording the event.
    if (entry.state !== "suspended" || entry.suspendedAt !== suspendedAt) return
    if (cause !== "socket-close" || elapsedExecutorMs(entry.lastAuthenticated, now) >= LIVENESS_GRACE_MS) {
      entry.stopAfter = undefined
      this.#stopOwned(entry, "SUSPENDED")
    }
  }

  #end(entry: GrantEntry, reason: GrantEndReason, sample?: ExecutorClockSample): void {
    let now = sample
    if (!now) {
      try { now = sampleExecutorClock(this.#clock) } catch {
        now = { wallMs: entry.deadline.approvedWallMs, monotonicNs: entry.deadline.approvedMonotonicNs }
      }
    }
    if (entry.suspendedAt) entry.suspendedMs += elapsedExecutorMs(entry.suspendedAt, now)
    entry.state = "ended"
    entry.endReason = reason
    entry.suspendedAt = undefined
    entry.stopAfter = undefined
    // Close admission before any user callback, disk write or socket notice.
    this.#stopOwned(entry, reason)
    entry.replay.forgetGrant(entry.grant.grantId)
    const grant = entry.grant
    this.#tombstones.set(grant.grantId, freezeTree({
      grantId: grant.grantId, requestId: grant.requestId, approvalId: grant.approvalId,
      serverId: grant.serverId, deviceId: grant.deviceId, profileId: grant.profileId,
      taskId: grant.taskId, runId: grant.runId, chatId: grant.chatId,
      endedAt: now.wallMs, endReason: reason,
    }))
    this.#persistTombstones()
    this.#audit(entry, "grant.ended")
    this.#effect(() => this.#options.onEnded?.(this.#snapshot(entry, now)))
  }

  #snapshot(entry: GrantEntry, sample?: ExecutorClockSample): GrantSnapshot {
    let now = sample
    if (!now) {
      try { now = sampleExecutorClock(this.#clock) } catch {
        now = { wallMs: entry.deadline.approvedWallMs, monotonicNs: entry.deadline.approvedMonotonicNs }
      }
    }
    const check = checkGrantDeadlineAt(entry.deadline, now)
    return Object.freeze({
      grant: entry.grant,
      ...entry.deadline,
      state: entry.state,
      sessionId: entry.sessionId,
      remainingMs: entry.state === "ended" || !check.ok ? 0 : check.remainingMs,
      suspendedMs: entry.suspendedMs + (entry.suspendedAt ? elapsedExecutorMs(entry.suspendedAt, now) : 0),
      sequenceHigh: entry.replay.getSequenceHigh(entry.grant.grantId),
      seenCommandCount: entry.replay.trackedCommandCount(entry.grant.grantId),
      ownedWorkCount: entry.owned.size,
      ...(entry.endReason ? { endReason: entry.endReason } : {}),
    })
  }

  #stopOwned(entry: GrantEntry, reason: OwnedWorkStopReason): void {
    const owned = [...entry.owned.values()]
    entry.owned.clear()
    for (const work of owned) {
      const key = `${entry.grant.grantId}\0${work.id}`
      const blocksVault = (entry.grant.scopes.some(isBroadScope) && !(work.kind === "transfer" && work.id.startsWith("channel:"))) || work.kind === "os-owned"
      if (blocksVault) this.#unsafeCleanup.set(key, { grantId: entry.grant.grantId, workId: work.id, pending: true })
      if (blocksVault) this.#persistCleanup()
      const report = (result?: void | OwnedWorkStopResult) => {
        const details = result ?? (work.kind === "os-owned"
          ? { outcome: "UNCANCELLABLE" as const, identity: work.id }
          : { outcome: "ABORTED" as const })
        if (blocksVault) {
          if (details.outcome === "ABORTED") this.#unsafeCleanup.delete(key)
          else this.#unsafeCleanup.set(key, { grantId: entry.grant.grantId, workId: work.id, pending: false })
          this.#persistCleanup()
        }
        this.#effect(() => this.#options.onCleanup?.(Object.freeze({
          grantId: entry.grant.grantId, workId: work.id, kind: work.kind, reason,
          ...details,
        })))
      }
      const failed = (error: unknown) => {
        report({ outcome: "UNCANCELLABLE", identity: work.id })
        this.#error(error)
      }
      try {
        const result = work.stop({ grantId: entry.grant.grantId, reason })
        if (result && typeof (result as Promise<unknown>).then === "function") {
          this.#track(Promise.resolve(result).then(report, failed))
        } else report(result as void | OwnedWorkStopResult)
      } catch (error) { failed(error) }
    }
  }

  #audit(entry: GrantEntry, event: GrantLifecycleAudit["event"]): void {
    const grant = entry.grant
    this.#effect(() => this.#options.audit?.(Object.freeze({
      event, serverId: grant.serverId, deviceId: grant.deviceId, profileId: grant.profileId,
      requestId: grant.requestId, grantId: grant.grantId, approvalId: grant.approvalId,
      taskId: grant.taskId, runId: grant.runId, chatId: grant.chatId,
      ...(entry.endReason ? { endReason: entry.endReason } : {}),
    })))
  }

  #persistTombstones(): void {
    if (!this.#options.tombstones) return
    const snapshot = this.listTombstones()
    this.#persistenceQueue = this.#persistenceQueue
      .then(() => this.#options.tombstones!.save(snapshot))
      .then(() => undefined)
      .catch((error) => this.#error(error))
    this.#track(this.#persistenceQueue)
  }

  #persistCleanup(): void {
    if (!this.#options.cleanup) return
    const records = this.unresolvedCleanup()
    this.#persistenceQueue = this.#persistenceQueue.then(() => this.#options.cleanup!.save(records)).then(() => undefined).catch(error => this.#error(error))
    this.#track(this.#persistenceQueue)
  }

  #effect(callback: () => unknown): void {
    try {
      const result = callback()
      if (result && typeof (result as Promise<unknown>).then === "function") {
        this.#track(Promise.resolve(result).then(() => undefined, (error) => this.#error(error)))
      }
    } catch (error) { this.#error(error) }
  }

  #track(promise: Promise<void>): void {
    this.#pending.add(promise)
    void promise.then(() => this.#pending.delete(promise), (error) => {
      this.#pending.delete(promise)
      this.#error(error)
    })
  }

  #error(error: unknown): void {
    try { this.#options.onError?.(error) } catch { /* Observer failures never reopen admission. */ }
  }

  #clearTimers(): void {
    if (this.#deadlineTimer !== undefined) clearTimeout(this.#deadlineTimer)
    if (this.#tickTimer !== undefined) clearTimeout(this.#tickTimer)
    this.#deadlineTimer = undefined
    this.#tickTimer = undefined
  }

  #scheduleTimers(): void {
    if (this.#options.autoStartTimers === false) return
    if (this.#deadlineTimer !== undefined) clearTimeout(this.#deadlineTimer)
    this.#deadlineTimer = undefined
    const live = [...this.#entries.values()].filter((entry) => entry.state !== "ended")
    if (this.#closed || !live.length) {
      this.#clearTimers()
      return
    }
    let nextMs = CLOCK_TICK_MS
    try {
      const now = sampleExecutorClock(this.#clock)
      const deadlines = live.flatMap((entry) => {
        const check = checkGrantDeadlineAt(entry.deadline, now)
        const values = [check.ok ? check.remainingMs : 0]
        if (entry.state === "active") values.push(LIVENESS_GRACE_MS - elapsedExecutorMs(entry.lastAuthenticated, now))
        if (entry.suspendedAt) values.push(SUSPENDED_CAP_MS - entry.suspendedMs - elapsedExecutorMs(entry.suspendedAt, now))
        if (entry.stopAfter) values.push(LIVENESS_GRACE_MS - elapsedExecutorMs(entry.stopAfter, now))
        return values
      })
      nextMs = Math.max(0, Math.min(...deadlines))
    } catch { nextMs = 0 }
    this.#deadlineTimer = setTimeout(() => {
      this.#deadlineTimer = undefined
      this.tick()
    }, Math.ceil(nextMs))
    this.#deadlineTimer.unref?.()
    if (this.#tickTimer === undefined) {
      this.#tickTimer = setTimeout(() => {
        this.#tickTimer = undefined
        this.tick()
      }, CLOCK_TICK_MS)
      this.#tickTimer.unref?.()
    }
  }
}
