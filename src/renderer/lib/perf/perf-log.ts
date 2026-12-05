/**
 * Always-on performance log, renderer side: what blocked this window's main
 * thread, for how long, and how slowly the terminal answered. Events are
 * batched and sent to the main process, which writes them to
 * ~/Library/Logs/Gora/perf.log (src/main/lib/perf).
 *
 * Idle cost: three PerformanceObservers (called only when something slow
 * happened) and one timer a second for the stall check. Nothing is sent, and
 * no flush timer runs, while nothing slow happens.
 *
 * Only timings, sizes, view names and ids are recorded — see the redaction
 * rule in src/shared/perf-log.ts.
 *
 * For other modules:
 *   markTerminalEcho(sentAt)  on the first output chunk after a key; `sentAt` is the
 *                             performance.now() of the moment the key was sent
 *   recordTerminalEcho(ms)    the same, when the caller measured the delay itself
 *   recordTerminalPaint(ms, drawn)  a key was painted `ms` after it was typed (`drawn`: the predictor drew it)
 *   recordTerminalPredict(counters, rtt)  what the predictor did since the last report
 *   recordTerminalOpen(info)  a terminal opened: attach and first-paint times
 *   setStreamingContext({ subChatId, messageBytes })  on every chunk of a streaming turn;
 *                             setStreamingContext(null) when the turn ends
 * All of them are no-ops until `startPerfLog()` ran (tests, the phone PWA).
 */
import { PERF_BATCH_MAX, PERF_SUSPEND_MS, sanitizePerfEvent, type PerfEvent } from "../../../shared/perf-log"

export const LONG_TASK_MS = 100
export const SLOW_EVENT_MS = 150
export const LONG_FRAME_MS = 100
export const STALL_CHECK_MS = 1_000
export const STALL_MS = 200
export const FLUSH_MS = 5_000
/** The wall clock ran this much further than the monotonic one: the machine slept. */
const SUSPEND_SLACK_MS = 2_000
const ECHO_SAMPLES_MAX = 500
const ECHO_MAX_MS = 60_000

/**
 * Main-thread stall check by timer drift: a timer due at a known time that
 * runs late was held up by whatever kept the thread busy. It sees what
 * `longtask` cannot attribute to this page (GC, a blocked process), but only
 * a stall that covers the moment the timer was due.
 */
export function createStallDetector(options: {
  intervalMs: number
  thresholdMs: number
  /** Monotonic clock (performance.now). */
  now: () => number
  /** Wall clock (Date.now): tells a sleeping machine from a busy thread. */
  wallNow: () => number
  onStall: (ms: number) => void
  onResume?: (ms: number) => void
}) {
  let dueAt = 0
  let wallDueAt = 0
  const arm = () => {
    dueAt = options.now() + options.intervalMs
    wallDueAt = options.wallNow() + options.intervalMs
  }
  arm()
  return {
    /** The next tick is due one interval from now (first run, or after ticks were skipped). */
    arm,
    /** Called by the timer; schedule the next timer right after. */
    tick() {
      const late = options.now() - dueAt
      const wallLate = options.wallNow() - wallDueAt
      arm()
      if (wallLate - late >= SUSPEND_SLACK_MS || late >= PERF_SUSPEND_MS) options.onResume?.(Math.max(late, wallLate))
      else if (late >= options.thresholdMs) options.onStall(late)
    },
  }
}

/**
 * Collects events and sends them in one message. The timer is armed by the
 * first event and not re-armed until the next one, so an idle window has no
 * timer. A burst is capped: what does not fit is counted and reported as one
 * `dropped` event.
 */
export function createBatcher(options: {
  flushMs: number
  maxEvents: number
  send: (events: PerfEvent[]) => void
  /** Last chance to push summaries before the batch leaves. */
  beforeFlush?: () => void
}) {
  let queue: PerfEvent[] = []
  let dropped = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  const flush = () => {
    options.beforeFlush?.()
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (!queue.length && !dropped) return
    const events = queue
    queue = []
    if (dropped) {
      events.push({ t: Date.now(), kind: "dropped", n: dropped })
      dropped = 0
    }
    try {
      options.send(events)
    } catch {
      // The log is best effort: a closed channel must not break the caller.
    }
  }
  const schedule = () => {
    if (!timer) timer = setTimeout(flush, options.flushMs)
  }
  return {
    push(event: PerfEvent) {
      if (queue.length >= options.maxEvents) dropped++
      else queue.push(event)
      schedule()
    },
    /** A flush is due even though no event is queued yet (pending summaries). */
    schedule,
    flush,
  }
}

interface SlowEventEntry {
  name: string
  startTime: number
  duration: number
  processingStart?: number
  processingEnd?: number
  target?: unknown
}

/** Where the event landed: enough to tell terminal typing from the composer. Never the element's content. */
function targetZone(target: unknown): string {
  const element = target as { closest?: (selector: string) => unknown } | null | undefined
  if (typeof element?.closest !== "function") return "none"
  if (element.closest(".xterm")) return "terminal"
  if (element.closest("textarea, input, [contenteditable='true']")) return "input"
  return "other"
}

/**
 * One line per observer callback: a slow frame delays every event of an
 * interaction alike (pointerup, mouseup and click report the same duration),
 * so one stands for all — the one whose handlers ran longest, which is where
 * the time went. Records the event type and its timings — not the key, the
 * text or the target's content.
 */
export function describeSlowEvents(entries: readonly SlowEventEntry[]): { startTime: number; fields: Record<string, number | string> } | null {
  const handling = (entry: SlowEventEntry) => (entry.processingEnd ?? 0) - (entry.processingStart ?? 0)
  let slowest: SlowEventEntry | null = null
  for (const entry of entries) {
    if (!slowest || handling(entry) > handling(slowest) || (handling(entry) === handling(slowest) && entry.duration > slowest.duration)) slowest = entry
  }
  if (!slowest) return null
  // Chromium leaves `target` empty on some entries of an interaction (pointerup): any of them names the place.
  const target = slowest.target ?? entries.find((entry) => entry.target)?.target
  const fields: Record<string, number | string> = { event: slowest.name, ms: slowest.duration, n: entries.length, target: targetZone(target) }
  if (typeof slowest.processingStart === "number") {
    fields.delayMs = slowest.processingStart - slowest.startTime
    if (typeof slowest.processingEnd === "number") fields.procMs = slowest.processingEnd - slowest.processingStart
  }
  return { startTime: slowest.startTime, fields }
}

interface LongFrameEntry {
  duration: number
  blockingDuration?: number
  scripts?: ReadonlyArray<{
    duration: number
    forcedStyleAndLayoutDuration?: number
    invokerType?: string
    sourceFunctionName?: string
    sourceURL?: string
    sourceCharPosition?: number
  }>
}

/** A long animation frame, with the script that took the most of it (function, bundle file, position). */
export function describeLongFrame(entry: LongFrameEntry): Record<string, number | string | undefined> {
  const scripts = entry.scripts ?? []
  let scriptMs = 0
  let layoutMs = 0
  let top: NonNullable<LongFrameEntry["scripts"]>[number] | undefined
  for (const script of scripts) {
    scriptMs += script.duration
    layoutMs += script.forcedStyleAndLayoutDuration ?? 0
    if (!top || script.duration > top.duration) top = script
  }
  return {
    ms: entry.duration,
    blockMs: entry.blockingDuration,
    scriptMs,
    layoutMs,
    n: scripts.length,
    invoker: top?.invokerType,
    fn: top?.sourceFunctionName,
    file: top?.sourceURL?.split(/[?#]/)[0]?.split("/").pop(),
    pos: top?.sourceCharPosition,
  }
}

export interface StreamingContext {
  subChatId: string
  /** Size of the streaming message so far, bytes. */
  messageBytes: number
}

export function createPerfLog(deps: { send: (events: PerfEvent[]) => void; now?: () => number; wallNow?: () => number }) {
  const now = deps.now ?? (() => performance.now())
  const wallNow = deps.wallNow ?? (() => Date.now())
  let view: string | undefined
  let streaming: (StreamingContext & { since: number }) | null = null
  let echo: number[] = []
  let echoCount = 0
  const paint = { pred: [] as number[], echo: [] as number[] }
  const paintCount = { pred: 0, echo: 0 }

  const batcher = createBatcher({
    flushMs: FLUSH_MS,
    maxEvents: PERF_BATCH_MAX,
    send: deps.send,
    beforeFlush: () => {
      flushPaint()
      if (!echoCount) return
      const sorted = echo.sort((a, b) => a - b)
      const at = (share: number) => sorted[Math.floor((sorted.length - 1) * share)]!
      record("terminal-echo", { n: echoCount, p50: at(0.5), p95: at(0.95), max: sorted[sorted.length - 1]! })
      echo = []
      echoCount = 0
    },
  })
  const flushPaint = () => {
    for (const reason of ["pred", "echo"] as const) {
      if (!paintCount[reason]) continue
      const sorted = paint[reason].sort((a, b) => a - b)
      const at = (share: number) => sorted[Math.floor((sorted.length - 1) * share)]!
      record("terminal-paint", { reason, n: paintCount[reason], p50: at(0.5), p95: at(0.95), max: sorted[sorted.length - 1]! })
      paint[reason] = []
      paintCount[reason] = 0
    }
  }

  /** `at`: when it started (epoch ms); now by default. */
  function record(kind: string, fields: Record<string, number | string | undefined> = {}, at = wallNow()): void {
    const event = sanitizePerfEvent({
      ...fields,
      t: at,
      kind,
      view,
      ...(streaming ? { subChatId: streaming.subChatId, messageBytes: streaming.messageBytes } : null),
    })
    if (event) batcher.push(event)
  }

  return {
    record,
    flush: batcher.flush,
    setView(next: string | null) {
      view = next ?? undefined
    },
    /** Summarised per batch (count, median, p95, max): one line per 5 s of typing, not one per key. */
    recordTerminalEcho(ms: number) {
      if (!(ms >= 0 && ms < ECHO_MAX_MS)) return
      echoCount++
      if (echo.length < ECHO_SAMPLES_MAX) echo.push(ms)
      batcher.schedule()
    },
    /** Key -> glyph painted, summarised per batch like the echo: `pred` when the predictor drew it, `echo` when the key waited for the server. */
    recordTerminalPaint(ms: number, drawn: boolean) {
      if (!(ms >= 0 && ms < ECHO_MAX_MS)) return
      const reason = drawn ? "pred" : "echo"
      paintCount[reason]++
      if (paint[reason].length < ECHO_SAMPLES_MAX) paint[reason].push(ms)
      batcher.schedule()
    },
    /**
     * The turn streaming right now; attached to every event recorded meanwhile. One slot:
     * with several turns streaming, the one that reported last. Clearing writes a
     * `stream-end` line with the turn's duration and final size.
     */
    setStreamingContext(context: StreamingContext | null) {
      if (context) {
        const since = streaming?.subChatId === context.subChatId ? streaming.since : now()
        streaming = { subChatId: context.subChatId, messageBytes: context.messageBytes, since }
        return
      }
      if (!streaming) return
      record("stream-end", { ms: now() - streaming.since })
      streaming = null
    },
  }
}

export type PerfLog = ReturnType<typeof createPerfLog>

let active: PerfLog | null = null

/** The first output chunk after a key arrived; `sentAt` is performance.now() when the key was sent. */
export function markTerminalEcho(sentAt: number): void {
  active?.recordTerminalEcho(performance.now() - sentAt)
}

/** A typed key was painted `ms` later; `drawn`: the predictor drew it before the server answered. */
export function recordTerminalPaint(ms: number, drawn: boolean): void {
  active?.recordTerminalPaint(ms, drawn)
}

/** What the predictor did since the last report (counts, skips by reason) and its smoothed echo round trip. */
export function recordTerminalPredict(
  counters: { drawn: number; skipped: number; unmodelled: number; confirmed: number; mismatch: number; timeout: number; reasons: Partial<Record<string, number>> },
  rtt: number | null,
): void {
  const fields: Record<string, number | undefined> = {
    drawn: counters.drawn, skipped: counters.skipped, unmodelled: counters.unmodelled,
    confirmed: counters.confirmed, mismatch: counters.mismatch, timeout: counters.timeout,
    rtt: rtt ?? undefined,
  }
  for (const [reason, n] of Object.entries(counters.reasons)) fields[`s_${reason}`] = n
  active?.record("terminal-predict", fields)
}

/** A terminal opened: createOrAttach answered after `attachMs`, the first output was painted after `readyMs`. */
export function recordTerminalOpen(info: { attachMs: number; readyMs: number | null; replayChars: number }): void {
  active?.record("terminal-open", { attachMs: info.attachMs, readyMs: info.readyMs ?? undefined, replayChars: info.replayChars })
}

/** Which renderer the terminal ended up with (`webgl`, `dom`). */
export function recordTerminalRenderer(renderer: string, reason?: string): void {
  active?.record("terminal-renderer", { v: renderer, reason })
}

/** Terminal echo latency measured by the caller, ms. */
export function recordTerminalEcho(ms: number): void {
  active?.recordTerminalEcho(ms)
}

export function setStreamingContext(context: StreamingContext | null): void {
  active?.setStreamingContext(context)
}

/** Which top-level view is on screen (`workspace`, `dashboard`, `settings`). */
export function setPerfView(view: string | null): void {
  active?.setView(view)
}

/**
 * Starts the log in the desktop app's window; does nothing where the preload
 * did not expose the channel (tests, the phone PWA) and on a second call.
 * Returns whether this call started it.
 */
export function startPerfLog(): boolean {
  if (active || typeof window === "undefined" || typeof PerformanceObserver === "undefined") return false
  const api = window.goraPerf
  if (!api) return false
  const log = createPerfLog({ send: (events) => api.send(events) })
  active = log

  const supported = PerformanceObserver.supportedEntryTypes ?? []
  const origin = performance.timeOrigin
  const observe = (type: string, options: object, handle: (entries: PerformanceEntry[]) => void) => {
    if (!supported.includes(type)) return
    try {
      new PerformanceObserver((list) => handle(list.getEntries())).observe({ type, ...options })
    } catch {
      // An entry type this Chromium does not know: the other observers still run.
    }
  }
  observe("longtask", {}, (entries) => {
    for (const entry of entries) if (entry.duration >= LONG_TASK_MS) log.record("longtask", { ms: entry.duration }, origin + entry.startTime)
  })
  observe("event", { durationThreshold: SLOW_EVENT_MS }, (entries) => {
    const slow = describeSlowEvents(entries)
    if (slow) log.record("event", slow.fields, origin + slow.startTime)
  })
  observe("long-animation-frame", {}, (entries) => {
    for (const entry of entries) if (entry.duration >= LONG_FRAME_MS) log.record("frame", describeLongFrame(entry), origin + entry.startTime)
  })

  const detector = createStallDetector({
    intervalMs: STALL_CHECK_MS,
    thresholdMs: STALL_MS,
    now: () => performance.now(),
    wallNow: () => Date.now(),
    onStall: (ms) => log.record("stall", { ms }, Date.now() - ms),
    onResume: (ms) => log.record("resume", { ms }, Date.now() - ms),
  })
  const check = () => {
    // A hidden window may have its timers throttled: lateness there is not a freeze anyone saw.
    if (document.visibilityState === "hidden") detector.arm()
    else detector.tick()
    setTimeout(check, STALL_CHECK_MS)
  }
  setTimeout(check, STALL_CHECK_MS)
  window.addEventListener("pagehide", () => log.flush())
  return true
}

/** Tests only. */
export function setActivePerfLogForTests(log: PerfLog | null): void {
  active = log
}
