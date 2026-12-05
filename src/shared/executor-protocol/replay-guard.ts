import { MAX_CLOCK_SKEW_MS, MAX_COMMAND_TTL_MS, MAX_SEEN_COMMAND_IDS, RejectionCode } from './schemas'

export interface ReplayCommand {
  commandId: string
  grantId: string
  sessionId: string
  sequence: number
  issuedAt: number
  expiresAt: number
}
export type ReplayCheckResult = { ok: true } | { ok: false; code: RejectionCode }
interface GrantReplayState { sequenceHigh: number; commands: Set<string> }

/** A successful check is pure; accept is called only after full admission. */
export class ExecutorReplayGuard {
  readonly #grants = new Map<string, GrantReplayState>()
  readonly #now: () => number
  readonly #usedSessions = new Set<string>()
  #sessionId: string | undefined

  constructor(options: { now?: () => number; currentSessionId?: string } = {}) {
    this.#now = options.now ?? Date.now
    this.#sessionId = options.currentSessionId
    if (this.#sessionId) this.#usedSessions.add(this.#sessionId)
  }

  setSession(sessionId: string): void {
    if (!sessionId) throw new Error('A current session is required')
    if (sessionId === this.#sessionId) return
    if (this.#usedSessions.has(sessionId)) throw new Error('Cannot reuse a retired session')
    this.#usedSessions.add(sessionId)
    this.#sessionId = sessionId
    for (const state of this.#grants.values()) state.sequenceHigh = 0
  }

  /** A current-session override previews reconnect admission without resetting state. */
  check(command: ReplayCommand, now = this.#now(), currentSessionId = this.#sessionId): ReplayCheckResult {
    const state = this.#grants.get(command.grantId)
    // First-failure order is the wire admission order in §4.2.
    if (state?.commands.has(command.commandId)) return { ok: false, code: RejectionCode.REPLAY_REJECTED }
    if (!currentSessionId || command.sessionId !== currentSessionId) return { ok: false, code: RejectionCode.STALE_SESSION }
    const sequenceHigh = currentSessionId === this.#sessionId ? (state?.sequenceHigh ?? 0) : 0
    if (!Number.isSafeInteger(command.sequence) || command.sequence <= sequenceHigh) return { ok: false, code: RejectionCode.REPLAY_REJECTED }
    if (!Number.isSafeInteger(now) || !Number.isSafeInteger(command.issuedAt) || command.issuedAt < 0 || !Number.isSafeInteger(command.expiresAt) || command.expiresAt <= command.issuedAt) return { ok: false, code: RejectionCode.COMMAND_EXPIRED }
    if (command.issuedAt > now + MAX_CLOCK_SKEW_MS) return { ok: false, code: RejectionCode.COMMAND_NOT_YET_VALID }
    if (command.expiresAt - command.issuedAt > MAX_COMMAND_TTL_MS || command.expiresAt < now) return { ok: false, code: RejectionCode.COMMAND_EXPIRED }
    if (state && state.commands.size >= MAX_SEEN_COMMAND_IDS) return { ok: false, code: RejectionCode.REPLAY_REJECTED }
    return { ok: true }
  }

  accept(command: ReplayCommand, now = this.#now()): ReplayCheckResult {
    const result = this.check(command, now)
    if (!result.ok) return result
    let state = this.#grants.get(command.grantId)
    if (!state) {
      state = { sequenceHigh: 0, commands: new Set() }
      this.#grants.set(command.grantId, state)
    }
    state.commands.add(command.commandId)
    state.sequenceHigh = command.sequence
    return result
  }

  getSequenceHigh(grantId: string): number { return this.#grants.get(grantId)?.sequenceHigh ?? 0 }
  trackedCommandCount(grantId: string): number { return this.#grants.get(grantId)?.commands.size ?? 0 }
  forgetGrant(grantId: string): void { this.#grants.delete(grantId) }
}
