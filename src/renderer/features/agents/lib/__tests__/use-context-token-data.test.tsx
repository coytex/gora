// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { STREAMING_TOKEN_REFRESH_MS, useContextTokenData, type ContextTokenData } from "../use-context-token-data"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const msg = (id: string, role: string, text: string) => ({ id, role, parts: [{ type: "text", text }] })

afterEach(() => { vi.useRealTimers() })

describe("useContextTokenData trailing refresh", () => {
  it("catches up after the throttle even when no further render happens while streaming", () => {
    vi.useFakeTimers()
    let latest: ContextTokenData | null = null
    const Probe = ({ messages }: { messages: ReturnType<typeof msg>[] }) => { latest = useContextTokenData(messages, "local", true); return null }
    const host = document.createElement("div")
    const root = createRoot(host)
    const first = [msg("1", "user", "x".repeat(400))]
    act(() => root.render(<Probe messages={first} />))
    const before = latest!.totalInputTokens
    // Same count, longer text, 0.5 s later: the cached value is reused
    act(() => { vi.advanceTimersByTime(500) })
    const grown = [msg("1", "user", "x".repeat(4000))]
    act(() => root.render(<Probe messages={grown} />))
    expect(latest!.totalInputTokens).toBe(before)
    // No new render from outside: the timer alone must bring the meter up to date
    act(() => { vi.advanceTimersByTime(STREAMING_TOKEN_REFRESH_MS) })
    expect(latest!.totalInputTokens).toBeGreaterThan(before)
    act(() => root.unmount())
  })
})
