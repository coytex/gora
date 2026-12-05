import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { BATCH_DURATION_MS, BATCH_MAX_SIZE, DataBatcher, IMMEDIATE_MAX_CHARS } from "../data-batcher"
import { ScrollbackBuffer } from "../scrollback"
import { createBackpressure, attachSocket, bufferedAmountOf } from "../backpressure"

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe("DataBatcher", () => {
  it("lets a lone key echo through with no added delay", () => {
    const out: string[] = []
    const batcher = new DataBatcher((data) => out.push(data), { immediateBelow: IMMEDIATE_MAX_CHARS })
    batcher.write("a")
    expect(out).toEqual(["a"])
    vi.advanceTimersByTime(BATCH_DURATION_MS * 2)
    batcher.write("b")
    expect(out).toEqual(["a", "b"])
  })

  it("batches a burst of reads into one flush per window", () => {
    const out: string[] = []
    const batcher = new DataBatcher((data) => out.push(data), { immediateBelow: IMMEDIATE_MAX_CHARS })
    batcher.write("first")
    for (let i = 0; i < 1000; i += 1) batcher.write("line\r\n")
    expect(out).toEqual(["first"])
    vi.advanceTimersByTime(BATCH_DURATION_MS)
    expect(out).toHaveLength(2)
    expect(out[1]).toBe("line\r\n".repeat(1000))
  })

  it("does not delay a tiny write that follows a long burst, once the window has passed", () => {
    const out: string[] = []
    const batcher = new DataBatcher((data) => out.push(data), { immediateBelow: IMMEDIATE_MAX_CHARS })
    batcher.write("x".repeat(1000))
    vi.advanceTimersByTime(BATCH_DURATION_MS)
    expect(out).toHaveLength(1)
    // right after a flush a write still joins the next window (a flood stays batched) ...
    batcher.write("j")
    expect(out).toHaveLength(1)
    vi.advanceTimersByTime(BATCH_DURATION_MS)
    expect(out).toHaveLength(2)
    // ... and once a window has passed quietly the next key goes out at once
    vi.advanceTimersByTime(BATCH_DURATION_MS)
    batcher.write("k")
    expect(out).toHaveLength(3)
  })

  it("flushes at the size limit without waiting", () => {
    const out: string[] = []
    const batcher = new DataBatcher((data) => out.push(data), { immediateBelow: IMMEDIATE_MAX_CHARS })
    batcher.write("a")
    batcher.write("x".repeat(BATCH_MAX_SIZE))
    expect(out).toHaveLength(2)
  })

  it("batches everything when the echo path is off (default)", () => {
    const out: string[] = []
    const batcher = new DataBatcher((data) => out.push(data))
    batcher.write("a")
    expect(out).toEqual([])
    vi.advanceTimersByTime(BATCH_DURATION_MS)
    expect(out).toEqual(["a"])
  })

  it("keeps a multi-byte character split across buffers together and flushes the rest on dispose", () => {
    const out: string[] = []
    const batcher = new DataBatcher((data) => out.push(data))
    const bytes = Buffer.from("я")
    batcher.write(bytes.subarray(0, 1))
    batcher.write(bytes.subarray(1))
    batcher.write("z")
    batcher.dispose()
    expect(out.join("")).toBe("яz")
  })
})

describe("ScrollbackBuffer", () => {
  it("returns what was written and counts characters", () => {
    const buffer = new ScrollbackBuffer(100)
    expect(buffer.append("abc")).toBe(3)
    expect(buffer.append("de")).toBe(5)
    expect(buffer.snapshot()).toEqual({ data: "abcde", end: 5 })
  })

  it("keeps the newest output within the bound and snaps to a line start", () => {
    const buffer = new ScrollbackBuffer(100)
    for (let i = 0; i < 100; i += 1) buffer.append(`line ${i}\r\n`)
    const { data, end } = buffer.snapshot()
    expect(data.length).toBeLessThanOrEqual(100)
    expect(data.endsWith("line 99\r\n")).toBe(true)
    expect(data.startsWith("line ")).toBe(true)
    expect(end).toBe(Array.from({ length: 100 }, (_, i) => `line ${i}\r\n`.length).reduce((a, b) => a + b))
  })

  it("never starts in the middle of a surrogate pair", () => {
    const buffer = new ScrollbackBuffer(5)
    buffer.append("😀😀😀😀")
    const { data } = buffer.snapshot()
    expect(data.charCodeAt(0)).not.toBeGreaterThanOrEqual(0xdc00)
  })

  it("keeps a full-screen app that started in the discarded part on the alternate screen", () => {
    const buffer = new ScrollbackBuffer(200)
    buffer.append("\x1b[?1049h")
    for (let i = 0; i < 100; i += 1) buffer.append(`\x1b[Hframe ${i}\r\n`)
    const { data } = buffer.snapshot()
    expect(data.startsWith("\x1b[?1049h")).toBe(true)
    expect(data.endsWith("frame 99\r\n")).toBe(true)
    // trimmed again: the marker survives (it is re-added, never stacked)
    for (let i = 0; i < 100; i += 1) buffer.append(`\x1b[Hframe ${i}\r\n`)
    const again = buffer.snapshot().data
    expect(again.startsWith("\x1b[?1049h")).toBe(true)
    expect(again.match(/1049h/g)).toHaveLength(1)
  })

  it("adds no alternate-screen switch when the app already left it, or switched again inside the kept text", () => {
    const left = new ScrollbackBuffer(200)
    left.append("\x1b[?1049h")
    left.append("\x1b[?1049l")
    for (let i = 0; i < 100; i += 1) left.append(`line ${i}\r\n`)
    expect(left.snapshot().data).not.toContain("1049")
    const kept = new ScrollbackBuffer(200)
    kept.append("\x1b[?1049h")
    for (let i = 0; i < 100; i += 1) kept.append(`x${i}\r\n`)
    kept.append("\x1b[?1049l\x1b[?1049h")
    expect(kept.snapshot().data.match(/1049h/g)).toHaveLength(1)
  })

  it("clear drops the text but offsets keep counting", () => {
    const buffer = new ScrollbackBuffer(100)
    buffer.append("abc")
    buffer.clear()
    expect(buffer.snapshot()).toEqual({ data: "", end: 3 })
    expect(buffer.append("d")).toBe(4)
  })
})

describe("createBackpressure", () => {
  function setup() {
    const state = { buffered: 0 }
    const pause = vi.fn()
    const resume = vi.fn()
    const backpressure = createBackpressure({ getBuffered: () => state.buffered, pause, resume, pauseAbove: 1000, resumeBelow: 200, pollMs: 50 })
    return { state, pause, resume, backpressure }
  }

  it("pauses above the limit, once, and resumes when the socket has drained", () => {
    const { state, pause, resume, backpressure } = setup()
    state.buffered = 500
    backpressure.check()
    expect(pause).not.toHaveBeenCalled()
    state.buffered = 1500
    backpressure.check()
    backpressure.check()
    expect(pause).toHaveBeenCalledTimes(1)
    // draining is polled; between the two thresholds it stays paused
    state.buffered = 600
    vi.advanceTimersByTime(100)
    expect(resume).not.toHaveBeenCalled()
    state.buffered = 100
    vi.advanceTimersByTime(50)
    expect(resume).toHaveBeenCalledTimes(1)
    // the poll stopped
    vi.advanceTimersByTime(500)
    expect(resume).toHaveBeenCalledTimes(1)
  })

  it("resumes on dispose so an unsubscribed stream never leaves the shell frozen", () => {
    const { state, resume, backpressure } = setup()
    state.buffered = 5000
    backpressure.check()
    backpressure.dispose()
    expect(resume).toHaveBeenCalledTimes(1)
    backpressure.dispose()
    expect(resume).toHaveBeenCalledTimes(1)
  })

  it("reads the socket's send buffer from a context, 0 for callers without one", () => {
    const socket = { bufferedAmount: 42 }
    const ctx = attachSocket({ identity: 1 }, socket)
    expect(bufferedAmountOf(ctx)).toBe(42)
    expect(bufferedAmountOf({ ...ctx })).toBe(42)
    socket.bufferedAmount = 7
    expect(bufferedAmountOf(ctx)).toBe(7)
    expect(bufferedAmountOf({ identity: 1 })).toBe(0)
    expect(bufferedAmountOf(undefined)).toBe(0)
  })
})
