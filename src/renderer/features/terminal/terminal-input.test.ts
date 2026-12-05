import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createTerminalInput, INPUT_COALESCE_MS } from "./terminal-input"
import { trimToOffset } from "./stream-replay"

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe("terminal input sender", () => {
  it("sends a key typed after a pause at once", () => {
    const send = vi.fn().mockResolvedValue(undefined)
    const input = createTerminalInput({ send, onError: vi.fn() })
    input.write("a")
    expect(send).toHaveBeenCalledWith("a")
  })

  it("joins keys that follow within the window into one ordered message", () => {
    const send = vi.fn().mockResolvedValue(undefined)
    const input = createTerminalInput({ send, onError: vi.fn() })
    input.write("a")
    input.write("b")
    input.write("c")
    expect(send).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(INPUT_COALESCE_MS)
    expect(send.mock.calls.map((call) => call[0])).toEqual(["a", "bc"])
  })

  it("reports a failed batch with its text so it can be resent", async () => {
    const onError = vi.fn()
    const boom = new Error("not found or not alive")
    const input = createTerminalInput({ send: () => Promise.reject(boom), onError })
    input.write("ls\r")
    await vi.advanceTimersByTimeAsync(0)
    expect(onError).toHaveBeenCalledWith(boom, "ls\r")
  })

  it("reports a send that throws synchronously", () => {
    const onError = vi.fn()
    const boom = new Error("x")
    const input = createTerminalInput({ send: () => { throw boom }, onError })
    input.write("a")
    expect(onError).toHaveBeenCalledWith(boom, "a")
  })

  it("flush sends what is queued, dispose drops it", () => {
    const send = vi.fn().mockResolvedValue(undefined)
    const input = createTerminalInput({ send, onError: vi.fn() })
    input.write("a")
    input.write("b")
    input.flush()
    expect(send.mock.calls.map((call) => call[0])).toEqual(["a", "b"])
    input.write("c")
    input.dispose()
    vi.advanceTimersByTime(100)
    input.write("d")
    expect(send).toHaveBeenCalledTimes(2)
  })
})

describe("trimToOffset", () => {
  it("passes everything through without offsets (older server)", () => {
    expect(trimToOffset("abc", undefined, undefined)).toBe("abc")
    expect(trimToOffset("abc", 10, undefined)).toBe("abc")
    expect(trimToOffset("abc", undefined, 5)).toBe("abc")
  })

  it("drops a chunk the snapshot already holds", () => {
    expect(trimToOffset("abc", 10, 10)).toBeNull()
    expect(trimToOffset("abc", 7, 10)).toBeNull()
  })

  it("cuts the part of a chunk that straddles the snapshot", () => {
    // chunk covers characters 8..12, the snapshot ends at 10
    expect(trimToOffset("abcd", 12, 10)).toBe("cd")
  })

  it("keeps a chunk that starts at or after the snapshot", () => {
    expect(trimToOffset("abc", 13, 10)).toBe("abc")
    expect(trimToOffset("abc", 20, 10)).toBe("abc")
  })
})

describe("takeHeld", () => {
  it("puts the held keys in front of the next batch", async () => {
    const sent: string[] = []
    let held = "ab"
    const input = createTerminalInput({
      send: async (data) => void sent.push(data),
      onError: () => {},
      takeHeld: () => {
        const h = held
        held = ""
        return h
      },
    })
    input.write("c")
    input.flush()
    input.write("d")
    input.flush()
    expect(sent).toEqual(["abc", "d"])
    input.dispose()
  })
})
