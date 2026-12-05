// @vitest-environment jsdom
import { QueryClient, QueryObserver } from "@tanstack/react-query"
import { afterEach, describe, expect, it, vi } from "vitest"
import { eventDrivenInterval, FALLBACK_POLL_MS, isOrchestratorEventsLive, setOrchestratorEventsLive } from "./events-link"

afterEach(() => { setOrchestratorEventsLive(false); vi.useRealTimers() })

describe("eventDrivenInterval", () => {
  it("does not poll while the events arrive, polls every 10 s while they do not, and only when wanted", () => {
    expect(eventDrivenInterval(true)).toBe(false)
    expect(eventDrivenInterval(false)).toBe(FALLBACK_POLL_MS)
    expect(eventDrivenInterval(false, false)).toBe(false)
    expect(FALLBACK_POLL_MS).toBe(10_000)
  })
  it("tracks the subscription state", () => {
    expect(isOrchestratorEventsLive()).toBe(false)
    setOrchestratorEventsLive(true)
    expect(isOrchestratorEventsLive()).toBe(true)
  })
})

describe("measurement: the orchestrator panel's polls per minute", () => {
  const callsPerMinute = async (interval: number | false) => {
    vi.useFakeTimers()
    const client = new QueryClient()
    let calls = 0
    const observer = new QueryObserver(client, { queryKey: ["tasks"], queryFn: async () => ++calls, refetchInterval: interval, staleTime: 0 })
    const unsubscribe = observer.subscribe(() => {})
    await vi.advanceTimersByTimeAsync(10)
    calls = 0
    await vi.advanceTimersByTimeAsync(60_000)
    unsubscribe()
    client.clear()
    return calls
  }
  it("before: 3 queries at 1.5 s = about 120 calls a minute; now 0 with events, 6 per query without", async () => {
    const before = await callsPerMinute(1_500)
    const withEvents = await callsPerMinute(eventDrivenInterval(true))
    const withoutEvents = await callsPerMinute(eventDrivenInterval(false))
    expect(before).toBeGreaterThanOrEqual(39)
    expect(withEvents).toBe(0)
    expect(withoutEvents).toBeGreaterThanOrEqual(5)
    expect(withoutEvents).toBeLessThanOrEqual(6)
  })
})
