import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PERF_BATCH_MAX, type PerfEvent } from "../../../shared/perf-log"
import {
  FLUSH_MS,
  STALL_CHECK_MS,
  STALL_MS,
  createBatcher,
  createPerfLog,
  createStallDetector,
  describeLongFrame,
  describeSlowEvents,
  markTerminalEcho,
  recordTerminalEcho,
  setActivePerfLogForTests,
  setStreamingContext,
  startPerfLog,
} from "./perf-log"

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  setActivePerfLogForTests(null)
  vi.useRealTimers()
})

/** A page clock the test moves by hand: `busy` is time the timer could not run. */
function clocks() {
  const clock = { mono: 5_000, wall: 1_700_000_000_000 }
  return {
    now: () => clock.mono,
    wallNow: () => clock.wall,
    /** The timer fires `late` ms after it was due. */
    pass(late = 0) {
      clock.mono += STALL_CHECK_MS + late
      clock.wall += STALL_CHECK_MS + late
    },
    /** The machine slept: only the wall clock moved. */
    sleep(ms: number) {
      clock.wall += ms
    },
  }
}

describe("stall detector (timer drift)", () => {
  function detector() {
    const clock = clocks()
    const stalls: number[] = []
    const resumes: number[] = []
    const watch = createStallDetector({ intervalMs: STALL_CHECK_MS, thresholdMs: STALL_MS, now: clock.now, wallNow: clock.wallNow, onStall: (ms) => stalls.push(ms), onResume: (ms) => resumes.push(ms) })
    return { clock, stalls, resumes, watch }
  }

  it("reports how long the thread was stuck when the timer runs late", () => {
    const { clock, stalls, watch } = detector()
    clock.pass(730)
    watch.tick()
    expect(stalls).toEqual([730])
  })

  it("stays silent while timers run on time or only slightly late", () => {
    const { clock, stalls, resumes, watch } = detector()
    for (const late of [0, 3, 40, STALL_MS - 1]) {
      clock.pass(late)
      watch.tick()
    }
    expect(stalls).toEqual([])
    expect(resumes).toEqual([])
  })

  it("measures each stall from its own due time, not from the first one", () => {
    const { clock, stalls, watch } = detector()
    clock.pass(400)
    watch.tick()
    clock.pass(0)
    watch.tick()
    clock.pass(250)
    watch.tick()
    expect(stalls).toEqual([400, 250])
  })

  it("a machine that slept is a resume, not a stall", () => {
    const { clock, stalls, resumes, watch } = detector()
    clock.pass(0)
    clock.sleep(45_000)
    watch.tick()
    expect(stalls).toEqual([])
    expect(resumes).toEqual([45_000])
    // Where the monotonic clock also counts sleep, a minute-long gap is still not called a stall.
    clock.pass(3_600_000)
    watch.tick()
    expect(stalls).toEqual([])
    expect(resumes).toEqual([45_000, 3_600_000])
  })

  it("re-arming after skipped ticks forgets the gap (hidden window)", () => {
    const { clock, stalls, watch } = detector()
    clock.pass(20_000)
    watch.arm()
    clock.pass(0)
    watch.tick()
    expect(stalls).toEqual([])
  })
})

describe("batching", () => {
  const event = (n: number): PerfEvent => ({ t: n, kind: "longtask", ms: 100 + n })

  it("sends everything from one window as a single message", () => {
    const sent: PerfEvent[][] = []
    const batcher = createBatcher({ flushMs: FLUSH_MS, maxEvents: PERF_BATCH_MAX, send: (events) => sent.push(events) })
    batcher.push(event(1))
    vi.advanceTimersByTime(FLUSH_MS - 1)
    batcher.push(event(2))
    batcher.push(event(3))
    expect(sent).toEqual([])
    vi.advanceTimersByTime(1)
    expect(sent).toEqual([[event(1), event(2), event(3)]])
  })

  it("has no timer and sends nothing while nothing slow happens", () => {
    const send = vi.fn()
    const batcher = createBatcher({ flushMs: FLUSH_MS, maxEvents: PERF_BATCH_MAX, send })
    expect(vi.getTimerCount()).toBe(0)
    batcher.push(event(1))
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(FLUSH_MS)
    expect(send).toHaveBeenCalledTimes(1)
    // Back to idle: the timer is not re-armed until the next event.
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(60 * FLUSH_MS)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("caps a burst and says how many events it left out", () => {
    const sent: PerfEvent[][] = []
    const batcher = createBatcher({ flushMs: FLUSH_MS, maxEvents: 3, send: (events) => sent.push(events) })
    for (let n = 1; n <= 10; n++) batcher.push(event(n))
    vi.advanceTimersByTime(FLUSH_MS)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.slice(0, 3)).toEqual([event(1), event(2), event(3)])
    expect(sent[0]![3]).toMatchObject({ kind: "dropped", n: 7 })
    // The next window starts clean.
    batcher.push(event(11))
    vi.advanceTimersByTime(FLUSH_MS)
    expect(sent[1]).toEqual([event(11)])
  })

  it("flush() sends at once, and a failing channel does not throw into the caller", () => {
    const send = vi.fn(() => {
      throw new Error("channel closed")
    })
    const batcher = createBatcher({ flushMs: FLUSH_MS, maxEvents: PERF_BATCH_MAX, send })
    batcher.push(event(1))
    expect(() => batcher.flush()).not.toThrow()
    expect(send).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe("performance log", () => {
  function log() {
    const sent: PerfEvent[][] = []
    const clock = { mono: 0, wall: 1_700_000_000_000 }
    const perf = createPerfLog({ send: (events) => sent.push(events), now: () => clock.mono, wallNow: () => clock.wall })
    return { perf, sent, clock, all: () => sent.flat() }
  }

  it("tags what happens during a streaming turn with the sub-chat and its message size", () => {
    const { perf, clock, all } = log()
    perf.setView("workspace")
    perf.record("longtask", { ms: 120 })
    perf.setStreamingContext({ subChatId: "sc_1", messageBytes: 1_000_000 })
    clock.mono += 4_000
    perf.setStreamingContext({ subChatId: "sc_1", messageBytes: 5_300_000 })
    perf.record("longtask", { ms: 750 })
    clock.mono += 2_000
    perf.setStreamingContext(null)
    perf.record("stall", { ms: 300 })
    perf.flush()
    expect(all().map(({ t: _t, ...rest }) => rest)).toEqual([
      { kind: "longtask", ms: 120, view: "workspace" },
      { kind: "longtask", ms: 750, view: "workspace", subChatId: "sc_1", messageBytes: 5_300_000 },
      { kind: "stream-end", ms: 6_000, view: "workspace", subChatId: "sc_1", messageBytes: 5_300_000 },
      { kind: "stall", ms: 300, view: "workspace" },
    ])
  })

  it("summarises terminal echo per batch instead of logging every key", () => {
    const { perf, sent } = log()
    for (const ms of [160, 170, 165, 900, 158, 162, 161, 175, 168, 166]) perf.recordTerminalEcho(ms)
    // Nonsense is ignored.
    for (const ms of [-5, Number.NaN, 10 * 60_000]) perf.recordTerminalEcho(ms)
    expect(sent).toEqual([])
    vi.advanceTimersByTime(FLUSH_MS)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.map(({ t: _t, ...rest }) => rest)).toEqual([{ kind: "terminal-echo", n: 10, p50: 165, p95: 175, max: 900 }])
    expect(vi.getTimerCount()).toBe(0)
  })

  it("only lets redacted events into a batch", () => {
    const { perf, all } = log()
    perf.setView("my private note title")
    perf.record("event", { event: "keydown", ms: 200, key: "p", text: "typed words" } as never)
    perf.setStreamingContext({ subChatId: "two words", messageBytes: 10 })
    perf.record("longtask", { ms: 150 })
    perf.flush()
    expect(all().map(({ t: _t, ...rest }) => rest)).toEqual([
      { kind: "event", event: "keydown", ms: 200 },
      { kind: "longtask", ms: 150, messageBytes: 10 },
    ])
  })

  it("the module API is silent until the log is started, then feeds it", () => {
    expect(startPerfLog()).toBe(false) // no window.goraPerf here
    expect(() => {
      recordTerminalEcho(160)
      markTerminalEcho(0)
      setStreamingContext({ subChatId: "sc_1", messageBytes: 1 })
    }).not.toThrow()
    expect(vi.getTimerCount()).toBe(0)

    const { perf, sent } = log()
    setActivePerfLogForTests(perf)
    const spy = vi.spyOn(performance, "now").mockReturnValue(1_234)
    markTerminalEcho(1_000)
    spy.mockRestore()
    recordTerminalEcho(180)
    setStreamingContext({ subChatId: "sc_2", messageBytes: 42 })
    vi.advanceTimersByTime(FLUSH_MS)
    expect(sent[0]!.map(({ t: _t, ...rest }) => rest)).toEqual([{ kind: "terminal-echo", n: 2, p50: 180, p95: 180, max: 234, subChatId: "sc_2", messageBytes: 42 }])
  })

  it("costs microseconds per event (benchmark)", () => {
    vi.useRealTimers()
    const { perf, sent } = log()
    const rounds = 20_000
    const started = performance.now()
    for (let n = 0; n < rounds; n++) {
      perf.record("longtask", { ms: 100 + (n % 50) })
      if (n % PERF_BATCH_MAX === PERF_BATCH_MAX - 1) perf.flush()
    }
    const perEventMs = (performance.now() - started) / rounds
    console.log(`[perf-log bench] record(): ${(perEventMs * 1000).toFixed(2)} us per event`)
    expect(sent.flat()).toHaveLength(rounds)
    // Generous bound for a loaded CI box; measured ~1 us.
    expect(perEventMs).toBeLessThan(0.05)
  })
})

describe("observer entries", () => {
  it("a slow key press is logged as its type and timings — never the key or the text around it", () => {
    const target = { closest: (selector: string) => (selector === ".xterm" ? {} : null), textContent: "secret shell output", value: "hunter2" }
    const entries = [
      { name: "keydown", startTime: 1_000, duration: 320, processingStart: 1_290, processingEnd: 1_300, target, key: "h", code: "KeyH" },
      { name: "keypress", startTime: 1_000, duration: 312, processingStart: 1_300, processingEnd: 1_301, target },
    ]
    const slow = describeSlowEvents(entries)!
    expect(slow).toEqual({ startTime: 1_000, fields: { event: "keydown", ms: 320, n: 2, target: "terminal", delayMs: 290, procMs: 10 } })
    expect(JSON.stringify(slow)).not.toMatch(/KeyH|hunter2|secret/)
  })

  it("of one interaction's events, logs the one whose handler took the time (as Chromium 152 reports a slow click)", () => {
    const button = { closest: () => null }
    const slow = describeSlowEvents([
      { name: "pointerup", startTime: 500, duration: 296, processingStart: 500, processingEnd: 500, target: null },
      { name: "mouseup", startTime: 500, duration: 296, processingStart: 500, processingEnd: 500, target: button },
      { name: "click", startTime: 500, duration: 296, processingStart: 500, processingEnd: 760, target: button },
    ])!
    expect(slow.fields).toEqual({ event: "click", ms: 296, n: 3, target: "other", delayMs: 0, procMs: 260 })
    // No handler stands out (the thread was busy before the event ran): the longest, placed by whichever entry kept its target.
    const delayed = describeSlowEvents([
      { name: "pointerup", startTime: 0, duration: 420, processingStart: 400, processingEnd: 400, target: null },
      { name: "mouseup", startTime: 0, duration: 410, processingStart: 400, processingEnd: 400, target: { closest: (selector: string) => (selector === ".xterm" ? {} : null) } },
    ])!
    expect(delayed.fields).toEqual({ event: "pointerup", ms: 420, n: 2, target: "terminal", delayMs: 400, procMs: 0 })
  })

  it("names where the event landed", () => {
    const zone = (matches: string | null, extra: object = {}) =>
      describeSlowEvents([{ name: "click", startTime: 0, duration: 200, target: matches === null ? null : { closest: (selector: string) => (selector === matches ? {} : null), ...extra } }])!.fields.target
    expect(zone(".xterm")).toBe("terminal")
    expect(zone("textarea, input, [contenteditable='true']")).toBe("input")
    expect(zone("nothing")).toBe("other")
    expect(zone(null)).toBe("none")
    expect(describeSlowEvents([])).toBeNull()
  })

  it("a long frame names the script that took most of it by function, bundle file and position", () => {
    expect(
      describeLongFrame({
        duration: 640,
        blockingDuration: 590,
        scripts: [
          { duration: 40, forcedStyleAndLayoutDuration: 5, invokerType: "event-listener", sourceFunctionName: "onClick", sourceURL: "file:///Applications/Gora.app/out/renderer/assets/index-a1b2.js", sourceCharPosition: 10 },
          { duration: 520, forcedStyleAndLayoutDuration: 80, invokerType: "user-callback", sourceFunctionName: "replaceMessage", sourceURL: "file:///Applications/Gora.app/out/renderer/assets/chat-9f.js?v=3#x", sourceCharPosition: 48_211 },
        ],
      }),
    ).toEqual({ ms: 640, blockMs: 590, scriptMs: 560, layoutMs: 85, n: 2, invoker: "user-callback", fn: "replaceMessage", file: "chat-9f.js", pos: 48_211 })
    expect(describeLongFrame({ duration: 120 })).toMatchObject({ ms: 120, scriptMs: 0, n: 0 })
  })
})
