import { describe, expect, it, vi } from "vitest"
import { createRunSink } from "./sink"
import type { UIMessageChunk } from "../claude/types"

describe("RunSink reentrant viewer delivery", () => {
  it("seals before close flush delivery so a viewer cannot admit a late delta or timer", () => {
    const durable: UIMessageChunk[] = []
    const delivered: UIMessageChunk[] = []
    const timers = new Map<number, () => void>()
    let timerId = 0
    let lateAccepted: boolean | undefined
    const sink = createRunSink({
      persist: chunk => durable.push(chunk),
      deliver: (_seq, chunk) => {
        delivered.push(chunk)
        if (chunk.type === "text-delta" && chunk.id === "A") {
          lateAccepted = sink.emit({ type: "text-delta", id: "C", delta: "late" })
        }
      },
      setTimer: callback => { timers.set(++timerId, callback); return timerId },
      clearTimer: id => { timers.delete(id as number) },
    })
    expect(sink.emit({ type: "text-delta", id: "A", delta: "first" })).toBe(true)
    sink.close({ type: "finish" })
    expect(lateAccepted).toBe(false)
    expect(timers.size).toBe(0)
    for (const callback of [...timers.values()]) callback()
    expect(durable).toEqual([{ type: "text-delta", id: "A", delta: "first" }, { type: "finish" }])
    expect(delivered).toEqual(durable)
    expect(sink.lastSeq).toBe(2)
  })

  it("preserves an accepted nested delta while a new stream flushes its predecessor", () => {
    const durable: UIMessageChunk[] = []
    const delivered: UIMessageChunk[] = []
    let nestedAccepted: boolean | undefined
    const sink = createRunSink({
      persist: chunk => durable.push(chunk),
      deliver: (_seq, chunk) => {
        delivered.push(chunk)
        if (chunk.type === "text-delta" && chunk.id === "A") {
          nestedAccepted = sink.emit({ type: "text-delta", id: "C", delta: "nested" })
        }
      },
      setTimer: () => "fixture", clearTimer: () => {},
    })
    sink.emit({ type: "text-delta", id: "A", delta: "first" })
    expect(sink.emit({ type: "text-delta", id: "B", delta: "second" })).toBe(true)
    sink.flush()
    sink.close({ type: "finish" })
    expect(nestedAccepted).toBe(true)
    expect(durable).toEqual([
      { type: "text-delta", id: "A", delta: "first" },
      { type: "text-delta", id: "B", delta: "second" },
      { type: "text-delta", id: "C", delta: "nested" },
      { type: "finish" },
    ])
    expect(delivered).toEqual(durable)
    expect(sink.lastSeq).toBe(4)
  })

  it("drains nested viewer emissions iteratively in FIFO order without recursive fan-out", () => {
    let persisted = 0
    let depth = 0
    let maximumDepth = 0
    const delivered: number[] = []
    const sink = createRunSink({
      persist: () => ++persisted,
      deliver: seq => {
        depth += 1
        maximumDepth = Math.max(maximumDepth, depth)
        try {
          delivered.push(seq)
          if (seq < 4096) expect(sink.emit({ type: "start-step" })).toBe(true)
        } finally { depth -= 1 }
      },
    })
    sink.emit({ type: "start" })
    sink.close()
    expect(maximumDepth).toBe(1)
    expect(delivered).toEqual(Array.from({ length: 4096 }, (_, index) => index + 1))
    expect(persisted).toBe(4096)
    expect(sink.lastSeq).toBe(4096)
  })
})

describe("RunSink persistence failure containment", () => {
  it.each(["timer", "new event", "new delta stream", "byte limit", "close"])(
    "seals the sink on a failed %s flush without delivering or throwing from its owner callback",
    (boundary) => {
      let timer: (() => void) | undefined
      const persist = vi.fn(() => { throw new Error("fixture persistence error") })
      const deliver = vi.fn()
      const failed = vi.fn()
      const clearTimer = vi.fn()
      const sink = createRunSink({
        persist, deliver, onPersistenceError: failed,
        maxBufferBytes: boundary === "byte limit" ? 1 : 100,
        setTimer: callback => { timer = callback; return "timer" }, clearTimer,
      })
      expect(() => sink.emit({ type: "text-delta", id: "first", delta: "x" })).not.toThrow()
      expect(() => {
        if (boundary === "timer") timer!()
        if (boundary === "new event") expect(sink.emit({ type: "text-end", id: "first" })).toBe(false)
        if (boundary === "new delta stream") expect(sink.emit({ type: "text-delta", id: "second", delta: "y" })).toBe(false)
        if (boundary === "close") sink.close({ type: "finish" })
      }).not.toThrow()
      expect(sink.closed).toBe(true)
      expect(sink.lastSeq).toBe(0)
      expect(failed).toHaveBeenCalledOnce()
      expect(persist).toHaveBeenCalledOnce()
      expect(deliver).not.toHaveBeenCalled()
      expect(sink.emit({ type: "finish" })).toBe(false)
      sink.flush()
      sink.close({ type: "finish" })
      expect(persist).toHaveBeenCalledOnce()
      expect(failed).toHaveBeenCalledOnce()
    },
  )

  it("preserves synchronous persistence errors for standalone probes without a failure owner", () => {
    const sink = createRunSink({ persist: () => { throw new Error("probe failed") }, deliver: vi.fn() })
    expect(() => sink.emit({ type: "start" })).toThrow("probe failed")
    expect(sink.closed).toBe(true)
    expect(sink.lastSeq).toBe(0)
  })
})
