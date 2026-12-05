/**
 * What the owner feels in the terminal, measured where he feels it: from the key to the glyph on screen.
 *
 * The old «terminal-echo» perf line measured key -> the first output chunk of the server, which is the network
 * round trip whether or not predictive echo drew the key at once. This probe measures key -> painted:
 *
 *   - a key goes in with `key()`;
 *   - every write to xterm calls `written()` when xterm has parsed it; one animation frame later (xterm paints in
 *     its own frame callback, which was requested before ours) every key typed before that write counts as painted;
 *   - the sample is "pred" when the predictor drew the key itself, "echo" when it waited for the server.
 *
 * It also counts what the predictor did (drawn, skipped by reason, confirmed, rolled back) and how long a terminal
 * took to open (mount -> attach answered -> first output painted). Everything leaves through `sink` as numbers;
 * a harness may set `globalThis.__GORA_TERMINAL_PROBE__` to read the raw samples and the xterm instances.
 */
import type { PredictEvent, SkipReason } from "./predictive-echo"

export interface FeelCounters {
  drawn: number
  skipped: number
  unmodelled: number
  confirmed: number
  mismatch: number
  timeout: number
  /** Skips by reason. */
  reasons: Partial<Record<SkipReason, number>>
}

export interface FeelSink {
  /** One key painted `ms` after it was typed; `drawn` when the predictor drew it. */
  paint(ms: number, drawn: boolean): void
  /** Counters since the last report, with the predictor's smoothed round trip (ms, null when unknown). */
  counters(counters: FeelCounters, rtt: number | null): void
  /** The terminal opened: ms to the answer of createOrAttach and to the first painted output. */
  opened(info: { attachMs: number; readyMs: number | null; replayChars: number }): void
}

/** Raw samples for a harness (`globalThis.__GORA_TERMINAL_PROBE__ = {}` before the page loads). */
export interface TerminalProbeGlobal {
  samples?: Array<Record<string, number | string | boolean | null>>
  terms?: Record<string, unknown>
}

export function probeGlobal(): TerminalProbeGlobal | null {
  const g = globalThis as { __GORA_TERMINAL_PROBE__?: TerminalProbeGlobal }
  const probe = g.__GORA_TERMINAL_PROBE__
  if (!probe) return null
  probe.samples ??= []
  probe.terms ??= {}
  return probe
}

export function emptyCounters(): FeelCounters {
  return { drawn: 0, skipped: 0, unmodelled: 0, confirmed: 0, mismatch: 0, timeout: 0, reasons: {} }
}

/** Keys typed longer ago than this never got a glyph (a no-echo prompt): forget them. */
export const PENDING_KEY_MAX_MS = 5_000
/** Counters are reported at most this often, and only when something happened. */
export const COUNTERS_REPORT_MS = 5_000

export function createTerminalFeel(options: {
  sink: FeelSink
  now?: () => number
  /** Run `fn` after the next paint (requestAnimationFrame). */
  afterPaint?: (fn: () => void) => void
  rtt?: () => number | null
}) {
  const now = options.now ?? (() => performance.now())
  const afterPaint = options.afterPaint ?? ((fn) => requestAnimationFrame(() => fn()))
  const raw = probeGlobal()
  let pending: Array<{ at: number; drawn: boolean }> = []
  let counters = emptyCounters()
  let dirty = false
  let lastReportAt = Number.NEGATIVE_INFINITY
  let scheduled = false
  let openedAt = now()
  let attachMs: number | null = null
  let replayChars = 0
  let readyReported = false

  const reportCounters = () => {
    if (!dirty) return
    options.sink.counters(counters, options.rtt?.() ?? null)
    raw?.samples?.push({ k: "counters", ...flat(counters), rtt: options.rtt?.() ?? null })
    counters = emptyCounters()
    dirty = false
    lastReportAt = now()
  }

  return {
    /** A key of at most a few characters was typed; `drawn` is not known yet (see `predicted`). */
    key() {
      const t = now()
      pending = pending.filter((k) => t - k.at < PENDING_KEY_MAX_MS)
      pending.push({ at: t, drawn: false })
    },
    /** The predictor reported what it did with the newest key. */
    predicted(event: PredictEvent) {
      dirty = true
      switch (event.type) {
        case "drawn":
          counters.drawn += 1
          if (pending.length) pending[pending.length - 1]!.drawn = true
          break
        case "skipped":
          counters.skipped += 1
          counters.reasons[event.reason] = (counters.reasons[event.reason] ?? 0) + 1
          break
        case "unmodelled":
          counters.unmodelled += 1
          break
        case "confirmed":
          counters.confirmed += event.n
          break
        case "mismatch":
          counters.mismatch += 1
          break
        case "timeout":
          counters.timeout += 1
          break
      }
      if (now() - lastReportAt >= COUNTERS_REPORT_MS) reportCounters()
    },
    /** xterm parsed a write (the screen's `done` callback). */
    written() {
      if (pending.length === 0 && readyReported) return
      if (scheduled) return
      scheduled = true
      afterPaint(() => {
        scheduled = false
        const t = now()
        for (const key of pending) {
          const ms = t - key.at
          options.sink.paint(ms, key.drawn)
          raw?.samples?.push({ k: "paint", ms, drawn: key.drawn, at: t })
        }
        pending = []
        if (!readyReported && attachMs !== null) {
          readyReported = true
          const info = { attachMs, readyMs: t - openedAt, replayChars }
          options.sink.opened(info)
          raw?.samples?.push({ k: "open", ...info, at: t })
        }
        if (dirty && t - lastReportAt >= COUNTERS_REPORT_MS) reportCounters()
      })
    },
    /** createOrAttach answered; `chars` of history are about to be replayed. */
    attached(chars: number) {
      attachMs = now() - openedAt
      replayChars = chars
    },
    /** A new attach (restart): measure the open again. */
    reopen() {
      openedAt = now()
      attachMs = null
      readyReported = false
    },
    /** Send what was counted (before the terminal goes away). */
    flush: reportCounters,
  }
}

function flat(c: FeelCounters): Record<string, number> {
  const out: Record<string, number> = {
    drawn: c.drawn, skipped: c.skipped, unmodelled: c.unmodelled, confirmed: c.confirmed, mismatch: c.mismatch, timeout: c.timeout,
  }
  for (const [reason, n] of Object.entries(c.reasons)) out[`s_${reason}`] = n ?? 0
  return out
}

export type TerminalFeel = ReturnType<typeof createTerminalFeel>
