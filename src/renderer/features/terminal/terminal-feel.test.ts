import { describe, expect, it } from "vitest"
import { COUNTERS_REPORT_MS, PENDING_KEY_MAX_MS, createTerminalFeel, type FeelCounters } from "./terminal-feel"

function setup() {
  let t = 0
  const paints: Array<[number, boolean]> = []
  const counters: Array<[FeelCounters, number | null]> = []
  const opened: Array<{ attachMs: number; readyMs: number | null; replayChars: number }> = []
  let frames: Array<() => void> = []
  let frameRequests = 0
  const feel = createTerminalFeel({
    sink: {
      paint: (ms, drawn) => paints.push([ms, drawn]),
      counters: (c, rtt) => counters.push([c, rtt]),
      opened: (i) => opened.push(i),
    },
    now: () => t,
    afterPaint: (fn) => {
      frameRequests += 1
      frames.push(fn)
    },
    rtt: () => 170,
  })
  return {
    feel, paints, counters, opened,
    advance: (ms: number) => { t += ms },
    frame: (ms = 0) => { t += ms; const run = frames; frames = []; run.forEach((fn) => fn()) },
    frameRequests: () => frameRequests,
  }
}

describe("key to glyph", () => {
  it("measures a key that waited for the server's echo", () => {
    const s = setup()
    s.feel.key()
    s.feel.predicted({ type: "skipped", reason: "line" })
    s.advance(170)
    s.feel.written()
    s.frame(10)
    expect(s.paints).toEqual([[180, false]])
  })

  it("measures a key the predictor drew as one frame", () => {
    const s = setup()
    s.feel.key()
    s.feel.predicted({ type: "drawn" })
    s.feel.written()
    s.frame(8)
    expect(s.paints).toEqual([[8, true]])
  })

  it("resolves every key typed before the write", () => {
    const s = setup()
    s.feel.key(); s.feel.predicted({ type: "drawn" })
    s.advance(100)
    s.feel.key(); s.feel.predicted({ type: "skipped", reason: "blocked" })
    s.advance(60)
    s.feel.written()
    s.frame(5)
    expect(s.paints).toEqual([[165, true], [65, false]])
  })

  it("forgets keys that never got a glyph (a no-echo prompt)", () => {
    const s = setup()
    s.feel.key()
    s.advance(PENDING_KEY_MAX_MS + 1)
    s.feel.key()
    s.advance(20)
    s.feel.written()
    s.frame()
    expect(s.paints).toEqual([[20, false]])
  })

  it("asks for no frame on writes once the terminal is open and no key waits", () => {
    const s = setup()
    s.feel.attached(0)
    s.feel.written()
    s.frame()
    const requests = s.frameRequests()
    s.feel.written()
    s.feel.written()
    expect(s.frameRequests()).toBe(requests)
  })
})

describe("opening", () => {
  it("reports the attach and the first paint once", () => {
    const s = setup()
    s.advance(180)
    s.feel.attached(5000)
    s.advance(20)
    s.feel.written()
    s.frame(10)
    expect(s.opened).toEqual([{ attachMs: 180, readyMs: 210, replayChars: 5000 }])
    s.feel.written()
    s.frame()
    expect(s.opened).toHaveLength(1)
  })

  it("measures again after a restart", () => {
    const s = setup()
    s.feel.attached(0); s.feel.written(); s.frame(5)
    s.advance(1000)
    s.feel.reopen()
    s.advance(200)
    s.feel.attached(10)
    s.feel.written(); s.frame(4)
    expect(s.opened.at(-1)).toEqual({ attachMs: 200, readyMs: 204, replayChars: 10 })
  })
})

describe("predictor counters", () => {
  it("counts by kind and reason and reports with the round trip", () => {
    const s = setup()
    s.advance(COUNTERS_REPORT_MS)
    s.feel.key(); s.feel.predicted({ type: "skipped", reason: "line" })
    s.feel.predicted({ type: "drawn" })
    s.feel.predicted({ type: "confirmed", n: 3 })
    s.feel.predicted({ type: "unmodelled" })
    s.feel.predicted({ type: "mismatch" })
    s.feel.predicted({ type: "timeout" })
    s.feel.flush()
    // the first event reports at once (nothing was reported before), flush sends the rest
    const total = (key: "drawn" | "skipped" | "unmodelled" | "confirmed" | "mismatch" | "timeout") => s.counters.reduce((sum, [c]) => sum + c[key], 0)
    expect({ drawn: total("drawn"), skipped: total("skipped"), unmodelled: total("unmodelled"), confirmed: total("confirmed"), mismatch: total("mismatch"), timeout: total("timeout") })
      .toEqual({ drawn: 1, skipped: 1, unmodelled: 1, confirmed: 3, mismatch: 1, timeout: 1 })
    expect(s.counters.some(([c]) => c.reasons.line === 1)).toBe(true)
    expect(s.counters.every(([, rtt]) => rtt === 170)).toBe(true)
  })

  it("reports at most every few seconds and only when something happened", () => {
    const s = setup()
    s.advance(COUNTERS_REPORT_MS)
    s.feel.predicted({ type: "drawn" })
    expect(s.counters).toHaveLength(1)
    s.advance(100)
    s.feel.predicted({ type: "drawn" })
    expect(s.counters).toHaveLength(1)
    s.feel.flush()
    expect(s.counters).toHaveLength(2)
    s.feel.flush()
    expect(s.counters).toHaveLength(2)
  })
})
