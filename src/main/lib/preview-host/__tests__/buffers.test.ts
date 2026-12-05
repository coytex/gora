import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Batcher, PREVIEW_BUFFER_SIZE, PreviewLog, RingBuffer } from "../buffers"

describe("ring buffer", () => {
  it("keeps the newest entries", () => {
    const ring = new RingBuffer<number>(3)
    for (let i = 1; i <= 5; i++) ring.push(i)
    expect(ring.toArray()).toEqual([3, 4, 5])
    ring.clear()
    expect(ring.size).toBe(0)
  })
})

describe("preview log", () => {
  it("counts errors, warnings and failed requests for the badge", () => {
    const log = new PreviewLog()
    log.addConsole({ level: "log", text: "hi" })
    log.addConsole({ level: "warn", text: "careful" })
    log.addConsole({ level: "error", text: "boom" })
    log.addConsole({ level: "exception", text: "Uncaught" })
    log.requestStarted({ requestId: "1", method: "GET", url: "http://localhost:3000/a" })
    log.responseReceived("1", { status: 404 })
    log.requestFinished("1", 10)
    log.requestStarted({ requestId: "2", method: "GET", url: "http://localhost:3000/b" })
    log.requestFailed("2", "net::ERR_CONNECTION_REFUSED", false)
    log.requestStarted({ requestId: "3", method: "GET", url: "http://localhost:3000/c" })
    log.requestFailed("3", "net::ERR_ABORTED", true)
    log.requestStarted({ requestId: "4", method: "GET", url: "http://localhost:3000/d" })
    log.responseReceived("4", { status: 200 })
    expect(log.counts()).toEqual({ console: 4, warnings: 1, errors: 2, network: 4, failedRequests: 2, badge: 4 })
    expect(log.consoleEntries({ errorsOnly: true }).map((e) => e.text)).toEqual(["boom", "Uncaught"])
    expect(log.networkEntries({ errorsOnly: true }).map((e) => e.requestId)).toEqual(["1", "2"])
  })

  it("is bounded and truncates long text", () => {
    const log = new PreviewLog()
    for (let i = 0; i < PREVIEW_BUFFER_SIZE + 50; i++) log.addConsole({ level: "log", text: String(i) })
    expect(log.consoleEntries({ limit: 10_000 })).toHaveLength(PREVIEW_BUFFER_SIZE)
    expect(log.consoleEntries()).toHaveLength(200)
    expect(log.counts().console).toBe(PREVIEW_BUFFER_SIZE + 50)
    expect(log.addConsole({ level: "log", text: "x".repeat(5000) }).text.length).toBeLessThan(2100)
  })

  it("clears one kind without touching the other", () => {
    const log = new PreviewLog()
    log.addConsole({ level: "error", text: "e" })
    log.requestStarted({ requestId: "1", method: "GET", url: "u" })
    log.clear("console")
    expect(log.counts()).toMatchObject({ console: 0, errors: 0, network: 1 })
    log.clear("network")
    expect(log.counts().network).toBe(0)
  })

  it("stores no headers unless they were filtered in", () => {
    const log = new PreviewLog()
    log.requestStarted({ requestId: "1", method: "GET", url: "u" })
    log.responseReceived("1", { status: 200, headers: {} })
    expect(log.networkEntries()[0].headers).toBeUndefined()
  })
})

describe("batcher", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("hands items over once per interval, newest only", () => {
    const flush = vi.fn()
    const batcher = new Batcher<number>(200, 3, flush)
    for (let i = 1; i <= 10; i++) batcher.push(i)
    expect(flush).not.toHaveBeenCalled()
    vi.advanceTimersByTime(200)
    expect(flush).toHaveBeenCalledTimes(1)
    expect(flush).toHaveBeenCalledWith([8, 9, 10])
    vi.advanceTimersByTime(1000)
    expect(flush).toHaveBeenCalledTimes(1)
  })

  it("cancel drops what is waiting", () => {
    const flush = vi.fn()
    const batcher = new Batcher<number>(200, 3, flush)
    batcher.push(1)
    batcher.cancel()
    vi.advanceTimersByTime(500)
    expect(flush).not.toHaveBeenCalled()
  })
})
