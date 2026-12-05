import { afterEach, describe, expect, it, vi } from "vitest"
import { networkSignature, watchNetwork } from "../network-watch"

afterEach(() => vi.useRealTimers())

describe("networkSignature", () => {
  it("ignores loopback, link-local and ordering", () => {
    const a = networkSignature({
      lo0: [{ address: "127.0.0.1", family: "IPv4", internal: true } as never],
      en0: [
        { address: "192.168.1.5", family: "IPv4", internal: false } as never,
        { address: "fe80::1", family: "IPv6", internal: false } as never,
      ],
      en1: [{ address: "169.254.3.3", family: "IPv4", internal: false } as never],
    })
    expect(a).toBe("en0=192.168.1.5")
  })
})

describe("watchNetwork", () => {
  it("reports only real changes", () => {
    vi.useFakeTimers()
    let sig = "en0=10.0.0.2"
    const onChange = vi.fn()
    const watcher = watchNetwork({ read: () => sig, intervalMs: 1_000, onChange })
    vi.advanceTimersByTime(3_000)
    expect(onChange).not.toHaveBeenCalled()
    sig = "en0=172.20.10.4"
    vi.advanceTimersByTime(1_000)
    expect(onChange).toHaveBeenCalledWith("en0=172.20.10.4", "en0=10.0.0.2")
    vi.advanceTimersByTime(5_000)
    expect(onChange).toHaveBeenCalledTimes(1)
    watcher.stop()
    sig = ""
    vi.advanceTimersByTime(5_000)
    expect(onChange).toHaveBeenCalledTimes(1)
  })
})
