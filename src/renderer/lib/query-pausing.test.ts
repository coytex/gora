// @vitest-environment jsdom
import { QueryClient, QueryObserver, focusManager } from "@tanstack/react-query"
import { afterEach, describe, expect, it, vi } from "vitest"
import { installQueryPausing, isPollingActive, type PausingEnvironment } from "./query-pausing"

function fakeEnv(initial: { visible?: boolean; online?: boolean; link?: boolean } = {}) {
  const state = { visible: true, online: true, link: true, ...initial }
  const listeners = new Set<() => void>()
  const env: PausingEnvironment = {
    isDocumentVisible: () => state.visible,
    isNavigatorOnline: () => state.online,
    isServerLinkUp: () => state.link,
    subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn) } },
  }
  return { env, set: (next: Partial<typeof state>) => { Object.assign(state, next); listeners.forEach((fn) => fn()) } }
}

afterEach(() => { vi.useRealTimers() })

describe("isPollingActive", () => {
  it("needs a visible window, a network and the server link", () => {
    expect(isPollingActive(fakeEnv().env)).toBe(true)
    expect(isPollingActive(fakeEnv({ visible: false }).env)).toBe(false)
    expect(isPollingActive(fakeEnv({ online: false }).env)).toBe(false)
    expect(isPollingActive(fakeEnv({ link: false }).env)).toBe(false)
  })
})

describe("measurement: polls per minute of a 1.5 s interval query", () => {
  const perMinute = async (initial: { visible?: boolean; link?: boolean }) => {
    vi.useFakeTimers()
    const { env } = fakeEnv(initial)
    const undo = installQueryPausing(env)
    const client = new QueryClient()
    let calls = 0
    const observer = new QueryObserver(client, { queryKey: ["poll"], queryFn: async () => ++calls, refetchInterval: 1_500, staleTime: 0 })
    const unsubscribe = observer.subscribe(() => {})
    await vi.advanceTimersByTimeAsync(10)
    calls = 0
    await vi.advanceTimersByTimeAsync(60_000)
    unsubscribe()
    client.clear()
    undo()
    return calls
  }

  it("polls about 40 times a minute while the window is shown and linked", async () => {
    expect(await perMinute({})).toBeGreaterThanOrEqual(39)
  })
  it("polls zero times while the window is hidden", async () => {
    expect(await perMinute({ visible: false })).toBe(0)
  })
  it("polls zero times while the server link is down, and resumes with it", async () => {
    expect(await perMinute({ link: false })).toBe(0)
    vi.useFakeTimers()
    const { env, set } = fakeEnv({ link: false })
    const undo = installQueryPausing(env)
    const client = new QueryClient()
    client.mount()
    let calls = 0
    const observer = new QueryObserver(client, { queryKey: ["poll2"], queryFn: async () => ++calls, refetchInterval: 1_500 })
    const unsubscribe = observer.subscribe(() => {})
    await vi.advanceTimersByTimeAsync(10_000)
    const whileDown = calls
    set({ link: true })
    expect(focusManager.isFocused()).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(calls - whileDown).toBeGreaterThanOrEqual(6)
    unsubscribe()
    client.unmount()
    client.clear()
    undo()
  })
})
