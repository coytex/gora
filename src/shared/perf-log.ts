/**
 * The desktop performance log (~/Library/Logs/Gora/perf.log): what the
 * renderer, the preload and the main process agree on. The renderer batches
 * events over one IPC channel; the main process writes them as JSON lines.
 *
 * Redaction rule: an event holds timings, sizes, counts, and names or ids —
 * never message text, file contents, typed keys or tokens. `sanitizePerfEvent`
 * enforces it by shape on both sides of the channel: only the fields listed
 * here survive, a number must be finite, and a string must look like a name
 * or an id (no spaces, at most 64 characters). Anything else is dropped.
 */
export const PERF_LOG_CHANNEL = "perf:log"

/** Events one renderer batch may carry; the rest of a 5 s window is counted, not sent. */
export const PERF_BATCH_MAX = 200

/** A timer this late was not a busy thread: the machine slept or the process was suspended. */
export const PERF_SUSPEND_MS = 60_000

export type PerfLogMessage = { type: "batch"; events: unknown[] } | { type: "reveal" }

export interface PerfEvent {
  /** When it started, epoch ms. */
  t: number
  kind: string
  [field: string]: number | string
}

/** Timings (ms), sizes (bytes), counts and numeric ids. */
const NUMBER_FIELDS = [
  "ms", "delayMs", "procMs", "blockMs", "scriptMs", "layoutMs",
  "n", "p50", "p95", "p99", "max", "mean",
  "messageBytes", "pos", "wc", "pid",
  // terminal feel: predictor counters (and skips by reason), the session's echo round trip, opening times
  "drawn", "skipped", "unmodelled", "confirmed", "mismatch", "timeout", "rtt", "attachMs", "readyMs", "replayChars",
  "s_line", "s_blocked", "s_alt", "s_password", "s_busy", "s_row", "s_parser", "s_margin", "s_distrust", "s_fast", "s_off",
] as const

/** Names and ids. */
const NAME_FIELDS = ["view", "event", "target", "subChatId", "invoker", "fn", "file", "reason", "v"] as const

const NAME = /^[\w$.:@/-]{1,64}$/

export function sanitizePerfEvent(raw: unknown): PerfEvent | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const source = raw as Record<string, unknown>
  if (typeof source.kind !== "string" || !NAME.test(source.kind)) return null
  const at = source.t
  const event: PerfEvent = {
    t: typeof at === "number" && at > 0 && at < 1e14 ? Math.round(at) : Date.now(),
    kind: source.kind,
  }
  for (const field of NUMBER_FIELDS) {
    const value = source[field]
    if (typeof value === "number" && Number.isFinite(value)) event[field] = Math.round(value)
  }
  for (const field of NAME_FIELDS) {
    const value = source[field]
    if (typeof value === "string" && NAME.test(value)) event[field] = value
  }
  return event
}
