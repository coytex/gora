import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { sanitizePerfEvent, type PerfEvent } from "../../../shared/perf-log"
import {
  FLUSH_MS,
  createPerfLog,
  recordTerminalOpen,
  recordTerminalPaint,
  recordTerminalPredict,
  recordTerminalRenderer,
  setActivePerfLogForTests,
} from "./perf-log"

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  setActivePerfLogForTests(null)
  vi.useRealTimers()
})

function log() {
  const sent: PerfEvent[][] = []
  const perf = createPerfLog({ send: (events) => sent.push(events) })
  setActivePerfLogForTests(perf)
  return { perf, sent }
}
const bare = (events: PerfEvent[]) => events.map(({ t: _t, ...rest }) => rest)

describe("terminal paint summary", () => {
  it("summarises keys the predictor drew apart from keys that waited for the server", () => {
    const { sent } = log()
    for (const ms of [8, 9, 10, 12, 30]) recordTerminalPaint(ms, true)
    for (const ms of [170, 180, 175]) recordTerminalPaint(ms, false)
    for (const ms of [-1, Number.NaN, 10 * 60_000]) recordTerminalPaint(ms, true)
    vi.advanceTimersByTime(FLUSH_MS)
    expect(sent).toHaveLength(1)
    expect(bare(sent[0]!)).toEqual([
      { kind: "terminal-paint", reason: "pred", n: 5, p50: 10, p95: 12, max: 30 },
      { kind: "terminal-paint", reason: "echo", n: 3, p50: 175, p95: 175, max: 180 },
    ])
    expect(vi.getTimerCount()).toBe(0)
  })

  it("writes nothing while no key was painted", () => {
    const { sent } = log()
    vi.advanceTimersByTime(FLUSH_MS * 2)
    expect(sent).toEqual([])
  })
})

describe("terminal predictor counters, opening and renderer", () => {
  it("records the counters with the skips by reason and the round trip", () => {
    const { sent, perf } = log()
    recordTerminalPredict({ drawn: 12, skipped: 3, unmodelled: 2, confirmed: 14, mismatch: 1, timeout: 0, reasons: { line: 2, blocked: 1 } }, 168.4)
    perf.flush()
    expect(bare(sent[0]!)).toEqual([
      { kind: "terminal-predict", drawn: 12, skipped: 3, unmodelled: 2, confirmed: 14, mismatch: 1, timeout: 0, rtt: 168, s_line: 2, s_blocked: 1 },
    ])
  })

  it("leaves the round trip out while it is unknown", () => {
    const { sent, perf } = log()
    recordTerminalPredict({ drawn: 0, skipped: 1, unmodelled: 0, confirmed: 0, mismatch: 0, timeout: 0, reasons: { off: 1 } }, null)
    perf.flush()
    expect(sent[0]![0]).not.toHaveProperty("rtt")
  })

  it("records how long a terminal took to open and which renderer it got", () => {
    const { sent, perf } = log()
    recordTerminalOpen({ attachMs: 180, readyMs: 250, replayChars: 300000 })
    recordTerminalRenderer("dom", "load-failed")
    perf.flush()
    expect(bare(sent[0]!)).toEqual([
      { kind: "terminal-open", attachMs: 180, readyMs: 250, replayChars: 300000 },
      { kind: "terminal-renderer", v: "dom", reason: "load-failed" },
    ])
  })

  it("is a no-op until the perf log runs", () => {
    setActivePerfLogForTests(null)
    expect(() => {
      recordTerminalPaint(5, true)
      recordTerminalOpen({ attachMs: 1, readyMs: null, replayChars: 0 })
      recordTerminalRenderer("webgl")
    }).not.toThrow()
  })
})

describe("redaction of the new fields", () => {
  it("keeps the counters and refuses text in them", () => {
    expect(sanitizePerfEvent({ t: 1, kind: "terminal-predict", drawn: 3, s_line: 2, rtt: 170.4, typed: "ls -la", reason: "has space" })).toEqual({
      t: 1, kind: "terminal-predict", drawn: 3, s_line: 2, rtt: 170,
    })
  })
})
