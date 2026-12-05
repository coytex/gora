import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { IdleStopper } from "../idle"

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function make(seconds = 600) {
  const stopped: string[] = []
  const idle = new IdleStopper({ idleStopSec: () => seconds, stop: async (id) => { stopped.push(id) } })
  return { idle, stopped }
}

describe("idle stop", () => {
  it("stops an engine after the idle time once its last job ends", async () => {
    const { idle, stopped } = make(600)
    const release = idle.acquire("sdcpp")
    vi.advanceTimersByTime(3_600_000)
    expect(stopped).toEqual([])
    release()
    vi.advanceTimersByTime(599_000)
    expect(stopped).toEqual([])
    vi.advanceTimersByTime(2_000)
    expect(stopped).toEqual(["sdcpp"])
  })

  it("a new job cancels the countdown, and two jobs keep it running until both end", () => {
    const { idle, stopped } = make(60)
    const a = idle.acquire("speaches")
    a()
    vi.advanceTimersByTime(50_000)
    const b = idle.acquire("speaches")
    const c = idle.acquire("speaches")
    vi.advanceTimersByTime(120_000)
    b(); b()
    vi.advanceTimersByTime(120_000)
    expect(stopped).toEqual([])
    c()
    vi.advanceTimersByTime(61_000)
    expect(stopped).toEqual(["speaches"])
  })

  it("never stops when the idle time is 0", () => {
    const { idle, stopped } = make(0)
    idle.acquire("sdcpp")()
    vi.advanceTimersByTime(86_400_000)
    expect(stopped).toEqual([])
  })

  it("arm() starts a countdown for an engine nothing uses and forget() drops it", () => {
    const { idle, stopped } = make(30)
    idle.arm("a")
    idle.arm("b")
    idle.forget("b")
    vi.advanceTimersByTime(31_000)
    expect(stopped).toEqual(["a"])
  })
})
