import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CaptureGovernor, CaptureRefused, MIN_GAP_MS, MIN_IDLE_S } from "../capture-governor"

describe("capture governor (the Mac's fallback)", () => {
  let idle = 120
  let now = 10_000_000
  let aborted: string[] = []
  const make = () => new CaptureGovernor({ idleSeconds: () => idle, now: () => now, onAbort: (reason) => aborted.push(reason) })

  beforeEach(() => {
    vi.useFakeTimers()
    idle = 120
    now = 10_000_000
    aborted = []
  })
  afterEach(() => vi.useRealTimers())

  it("refuses while the owner is active, and says when to ask again", () => {
    const governor = make()
    idle = 4
    const gate = governor.gate()
    expect(gate).toMatchObject({ ok: false, reason: "active-user" })
    expect(gate.ok ? 0 : gate.waitMs).toBeGreaterThanOrEqual((MIN_IDLE_S - 4) * 1_000)
    expect(() => governor.begin({ gated: true })).toThrow(CaptureRefused)
    idle = MIN_IDLE_S
    expect(governor.gate()).toEqual({ ok: true })
  })

  it("keeps a gap of at least a minute after a capture ends, and never runs two at once", () => {
    const governor = make()
    const run = governor.begin({ gated: true })
    expect(governor.gate()).toMatchObject({ ok: false, reason: "busy" })
    run.end()
    now += 20_000
    const wait = governor.gate()
    expect(wait).toMatchObject({ ok: false, reason: "backoff" })
    expect(wait.ok ? 0 : wait.waitMs).toBe(MIN_GAP_MS - 20_000)
    now += MIN_GAP_MS
    expect(governor.gate()).toEqual({ ok: true })
  })

  it("stops a running capture the moment input arrives (the idle counter falls back)", () => {
    const governor = make()
    const run = governor.begin({ gated: true })
    idle = 125
    vi.advanceTimersByTime(1_000)
    expect(run.signal.aborted).toBe(false)
    idle = 0.3
    vi.advanceTimersByTime(1_000)
    expect(run.signal.aborted).toBe(true)
    expect(run.reason()).toBe("input")
    expect(aborted).toEqual(["input"])
    run.end()
  })

  it("quit cancels every running capture first, an agent's explicit one included", () => {
    const governor = make()
    const auto = governor.begin({ gated: true })
    const explicit = governor.begin({ gated: false })
    governor.abortAll("quit")
    expect(auto.signal.aborted && explicit.signal.aborted).toBe(true)
    expect(auto.reason()).toBe("quit")
    expect(aborted).toEqual(["quit", "quit"])
    auto.end()
    explicit.end()
    expect(governor.running).toBe(0)
  })

  it("an agent's explicit screenshot is not held back by the idle rule or the gap, and does not start the gap", () => {
    const governor = make()
    idle = 1
    const explicit = governor.begin({ gated: false })
    explicit.end()
    idle = 300
    expect(governor.gate()).toEqual({ ok: true })
  })

  it("unknown idle time (0) never allows a capture", () => {
    const governor = new CaptureGovernor({ idleSeconds: () => 0, now: () => now })
    expect(governor.gate().ok).toBe(false)
  })
})
