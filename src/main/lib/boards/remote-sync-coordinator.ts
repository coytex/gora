import type {
  BoardChangedPayload,
  BoardChangeReason,
} from "../../../shared/board-sync-events"

/**
 * Background poll interval. The /boards/v1 contract has no conditional GET
 * (ETag/If-None-Match), so every poll transfers a full snapshot; local
 * mutations, network changes, and app resume still wake a board immediately.
 */
export const BOARD_SYNC_INTERVAL_MS = 30_000
const MAX_SYNC_BACKOFF_MS = 15 * 60_000

export interface CoordinatedBoardSyncResult {
  status: string
  retryable: boolean
  error?: string
  /** False when the run changed no local data; unchanged runs stay silent. */
  changed?: boolean
  /** Server-requested pause (HTTP 429 Retry-After); honored even when forced. */
  retryAfterMs?: number
}

type Timer = ReturnType<typeof setInterval>
type SyncReason = Extract<
  BoardChangeReason,
  "local-mutation" | "sync-started" | "sync-finished" | "sync-failed"
> | "startup" | "periodic" | "manual" | "network-online" | "app-resume"

export interface BoardSyncCoordinatorOptions {
  listBoardIds: () => string[] | Promise<string[]>
  syncBoard: (
    boardId: string,
    reason: SyncReason,
  ) => Promise<CoordinatedBoardSyncResult>
  emit: (payload: BoardChangedPayload) => void
  intervalMs?: number
  now?: () => number
  random?: () => number
  isOnline?: () => boolean
  /** False while the boards module is off: no polling and no wakes; turning it on resumes. */
  isEnabled?: () => boolean
  setInterval?: typeof setInterval
  clearInterval?: typeof clearInterval
}

/**
 * Process-wide board scheduler. A board has at most one active sync; wakes that
 * arrive during a run are coalesced into exactly one follow-up run.
 */
export class BoardSyncCoordinator {
  readonly #options: BoardSyncCoordinatorOptions
  readonly #intervalMs: number
  readonly #inFlight = new Map<string, Promise<CoordinatedBoardSyncResult>>()
  readonly #polls = new Set<Promise<void>>()
  readonly #reruns = new Map<string, { reason: SyncReason; force: boolean }>()
  readonly #failures = new Map<string, { count: number; notBefore: number }>()
  readonly #retryAfter = new Map<string, number>()
  readonly #lastStatus = new Map<string, string>()
  #timer: Timer | undefined
  #started = false
  #stopped = false

  constructor(options: BoardSyncCoordinatorOptions) {
    this.#options = options
    this.#intervalMs = Math.max(1_000, options.intervalMs ?? BOARD_SYNC_INTERVAL_MS)
  }

  get started(): boolean {
    return this.#started && !this.#stopped
  }

  start(): void {
    if (this.started) return
    this.#started = true
    this.#stopped = false
    const schedule = this.#options.setInterval ?? setInterval
    this.#timer = schedule(() => {
      void this.poll("periodic")
    }, this.#intervalMs)
    this.#timer.unref?.()
    void this.poll("startup", true)
  }

  async stop(): Promise<void> {
    if (!this.#started) return
    this.#stopped = true
    if (this.#timer !== undefined) {
      const clear = this.#options.clearInterval ?? clearInterval
      clear(this.#timer)
      this.#timer = undefined
    }
    this.#reruns.clear()
    await Promise.allSettled([...this.#polls])
    await Promise.allSettled([...this.#inFlight.values()])
    this.#polls.clear()
    this.#inFlight.clear()
    this.#started = false
  }

  poll(reason: SyncReason = "periodic", force = false): Promise<void> {
    if (!this.started) return Promise.resolve()
    const run = this.#pollOnce(reason, force).catch(() => undefined)
    this.#polls.add(run)
    void run.finally(() => this.#polls.delete(run))
    return run
  }

  async #pollOnce(reason: SyncReason, force: boolean): Promise<void> {
    if (!(this.#options.isEnabled?.() ?? true)) return
    const boardIds = await this.#options.listBoardIds()
    if (!this.started) return
    await Promise.allSettled(
      boardIds.map((boardId) => this.#requestBoard(boardId, reason, force)),
    )
  }

  wake(boardId: string, reason: SyncReason = "local-mutation"): void {
    if (!this.started) return
    void this.#requestBoard(boardId, reason, true)
  }

  wakeAll(reason: SyncReason = "network-online"): void {
    if (!this.started) return
    void this.poll(reason, true)
  }

  syncNow(boardId: string): Promise<CoordinatedBoardSyncResult> {
    if (!this.started) {
      return Promise.resolve({
        status: "stopped",
        retryable: false,
        error: "Board sync coordinator is not running",
      })
    }
    return this.#requestBoard(boardId, "manual", true)
  }

  async waitForIdle(): Promise<void> {
    while (this.#polls.size > 0 || this.#inFlight.size > 0) {
      await Promise.allSettled([
        ...this.#polls,
        ...this.#inFlight.values(),
      ])
    }
  }

  #requestBoard(
    boardId: string,
    reason: SyncReason,
    force: boolean,
  ): Promise<CoordinatedBoardSyncResult> {
    const existing = this.#inFlight.get(boardId)
    if (!(this.#options.isEnabled?.() ?? true)) {
      return Promise.resolve({ status: "disabled", retryable: false })
    }
    if (existing) {
      const queued = this.#reruns.get(boardId)
      this.#reruns.set(boardId, {
        reason,
        force: force || queued?.force === true,
      })
      return existing
    }

    if (!(this.#options.isOnline?.() ?? true)) {
      const result = {
        status: "offline",
        retryable: true,
        error: "Network is offline",
      }
      this.#emit(boardId, "sync-failed", result.status, result.error)
      return Promise.resolve(result)
    }

    const backoff = this.#failures.get(boardId)
    const now = this.#now()
    const retryAfter = this.#retryAfter.get(boardId)
    if (retryAfter !== undefined && retryAfter > now) {
      // The server asked us to wait; neither periodic nor forced wakes may
      // ignore it.
      return Promise.resolve({
        status: "rateLimited",
        retryable: true,
        error: "Remote board asked to retry later",
      })
    }
    if (!force && backoff && backoff.notBefore > now) {
      return Promise.resolve({ status: "backoff", retryable: true })
    }

    // Background polls do not announce themselves; only user-visible runs
    // flip the board into a "syncing" state.
    const announced = reason !== "periodic"
    if (announced) this.#emit(boardId, "sync-started", "syncing")
    const run = this.#options.syncBoard(boardId, reason)
      .then((result) => {
        if (result.retryAfterMs !== undefined && result.retryAfterMs > 0) {
          this.#retryAfter.set(boardId, this.#now() + result.retryAfterMs)
        } else {
          this.#retryAfter.delete(boardId)
        }
        if (result.retryable) {
          const count = (this.#failures.get(boardId)?.count ?? 0) + 1
          const base = Math.min(
            this.#intervalMs * 2 ** Math.min(count - 1, 8),
            MAX_SYNC_BACKOFF_MS,
          )
          const jitter = 0.8 + 0.4 * this.#random()
          this.#failures.set(boardId, {
            count,
            notBefore: this.#now() + Math.round(base * jitter),
          })
        } else {
          this.#failures.delete(boardId)
        }
        this.#emitResult(boardId, announced, result)
        return result
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "Board synchronization failed"
        const count = (this.#failures.get(boardId)?.count ?? 0) + 1
        const base = Math.min(
          this.#intervalMs * 2 ** Math.min(count - 1, 8),
          MAX_SYNC_BACKOFF_MS,
        )
        this.#failures.set(boardId, {
          count,
          notBefore: this.#now() + Math.round(base * (0.8 + 0.4 * this.#random())),
        })
        const result = { status: "offline", retryable: true, error: message }
        this.#emitResult(boardId, announced, result)
        return result
      })
      .finally(() => {
        this.#inFlight.delete(boardId)
        const rerun = this.#reruns.get(boardId)
        this.#reruns.delete(boardId)
        if (rerun && this.started) {
          void this.#requestBoard(boardId, rerun.reason, rerun.force)
        }
      })

    this.#inFlight.set(boardId, run)
    return run
  }

  /**
   * Emits a finished run only when something is observable: it was announced,
   * its status/error changed, or it changed local data.
   */
  #emitResult(
    boardId: string,
    announced: boolean,
    result: CoordinatedBoardSyncResult,
  ): void {
    const key = `${result.status}\u0000${result.error ?? ""}`
    const statusChanged = this.#lastStatus.get(boardId) !== key
    this.#lastStatus.set(boardId, key)
    if (!announced && !statusChanged && result.changed === false) return
    this.#emit(
      boardId,
      result.retryable ? "sync-failed" : "sync-finished",
      result.status,
      result.error,
    )
  }

  #emit(
    boardId: string,
    reason: BoardChangeReason,
    syncStatus?: string,
    error?: string,
  ): void {
    try {
      this.#options.emit({
        boardId,
        reason,
        ...(syncStatus ? { syncStatus } : {}),
        ...(error ? { error } : {}),
        at: this.#now(),
      })
    } catch {
      // A closing renderer or status observer must not turn a completed sync
      // into a retry or reject the scheduler loop.
    }
  }

  #now(): number {
    return (this.#options.now ?? Date.now)()
  }

  #random(): number {
    return Math.min(1, Math.max(0, (this.#options.random ?? Math.random)()))
  }
}
