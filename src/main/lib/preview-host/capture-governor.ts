/**
 * When this Mac may take «Было/Стало» pictures (the fallback for a server with no working Chromium). Incident
 * 2026-11-29: pictures of up to 25 chats, one job after another, froze the app. So the desktop only captures when
 *  - the person has not touched the computer for MIN_IDLE_S seconds,
 *  - the last capture ended at least MIN_GAP_MS ago (and never two at once),
 * and a running capture stops at once when input arrives (the system's idle counter falls back) or the app quits.
 * An agent's explicit screenshot is not gated (someone is waiting for it) but still goes down with a quit.
 * Pure: the idle counter and the clock are injected (Electron's `powerMonitor.getSystemIdleTime()` in the app).
 */

export const MIN_IDLE_S = 30
export const MIN_GAP_MS = 60_000
const WATCH_MS = 1_000

export type GateRefusal = "active-user" | "backoff" | "busy"

export type Gate = { ok: true } | { ok: false; reason: GateRefusal; waitMs: number }

export interface CaptureRun {
  signal: AbortSignal
  /** Why it was stopped, when it was. */
  reason(): string | null
  end(): void
}

export interface GovernorDeps {
  /** Seconds since the last keyboard / mouse input anywhere on this computer (0 when unknown: nothing is taken). */
  idleSeconds(): number
  now(): number
  /** Called when running captures must stop at once (destroys the hidden pages). */
  onAbort?(reason: string): void
}

interface Active {
  controller: AbortController
  gated: boolean
  reason: string | null
  lastIdle: number
  timer: ReturnType<typeof setInterval> | null
}

export class CaptureGovernor {
  private lastEnd: number | null = null
  private readonly active = new Set<Active>()

  constructor(private deps: GovernorDeps) {}

  configure(deps: Partial<GovernorDeps>): void {
    this.deps = { ...this.deps, ...deps }
  }

  /** Could an automatic capture start now? `waitMs` is a good time to ask again. */
  gate(): Gate {
    if ([...this.active].some((run) => run.gated)) return { ok: false, reason: "busy", waitMs: 15_000 }
    const idle = this.deps.idleSeconds()
    if (idle < MIN_IDLE_S) return { ok: false, reason: "active-user", waitMs: Math.max(5_000, (MIN_IDLE_S - idle) * 1_000) }
    if (this.lastEnd !== null) {
      const since = this.deps.now() - this.lastEnd
      if (since < MIN_GAP_MS) return { ok: false, reason: "backoff", waitMs: MIN_GAP_MS - since }
    }
    return { ok: true }
  }

  /** Start a capture; throws `CaptureRefused` when it may not run now. `gated: false` is an agent's explicit screenshot. */
  begin(options: { gated: boolean }): CaptureRun {
    if (options.gated) {
      const verdict = this.gate()
      if (!verdict.ok) throw new CaptureRefused(verdict.reason, verdict.waitMs)
    }
    const run: Active = { controller: new AbortController(), gated: options.gated, reason: null, lastIdle: this.deps.idleSeconds(), timer: null }
    this.active.add(run)
    if (options.gated) {
      // Input anywhere resets the system's idle counter: it falls below what it was a second ago (or near zero)
      run.timer = setInterval(() => {
        const idle = this.deps.idleSeconds()
        if (idle < run.lastIdle - 1 || idle < 2) this.stop(run, "input")
        run.lastIdle = idle
      }, WATCH_MS)
      run.timer.unref?.()
    }
    return {
      signal: run.controller.signal,
      reason: () => run.reason,
      end: () => {
        if (!this.active.delete(run)) return
        if (run.timer) clearInterval(run.timer)
        if (run.gated) this.lastEnd = this.deps.now()
      },
    }
  }

  private stop(run: Active, reason: string): void {
    if (run.reason) return
    run.reason = reason
    run.controller.abort()
    try {
      this.deps.onAbort?.(reason)
    } catch {
      /* the pages are already gone */
    }
  }

  /** Quit (or the switch turned off): every running capture stops now. */
  abortAll(reason: string): void {
    for (const run of [...this.active]) this.stop(run, reason)
  }

  get running(): number {
    return this.active.size
  }
}

export class CaptureRefused extends Error {
  constructor(readonly reason: GateRefusal, readonly waitMs: number) {
    super(`capture refused: ${reason}`)
    this.name = "CaptureRefused"
  }
}

let shared: CaptureGovernor | null = null

/** The app's one governor; the Electron entry gives it the real idle counter (src/main/windows/preview-snapper.ts). */
export function getCaptureGovernor(): CaptureGovernor {
  shared ??= new CaptureGovernor({ idleSeconds: () => 0, now: Date.now })
  return shared
}

/** The quit path calls this first: a capture must never hold up the document handshake. */
export function cancelDesktopCaptures(reason = "quit"): void {
  shared?.abortAll(reason)
}
