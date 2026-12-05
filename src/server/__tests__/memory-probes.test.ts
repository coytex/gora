import { afterEach, describe, expect, it } from "vitest"
import { heapWatchdogTick } from "../heap-watchdog"
import { clearMemoryProbes, describeMemoryProbes, readMemoryProbes, registerMemoryProbe } from "../memory-probes"

const MB = 1048576
const stats = (used: number) => () => ({ usedHeap: used * MB, heapLimit: 4096 * MB, rss: 3000 * MB, external: 10 * MB })
afterEach(() => clearMemoryProbes())

describe("memory probes", () => {
  it("lists the largest consumers first (bytes before item counts), skips empty and failing probes", () => {
    registerMemoryProbe("transcripts", () => 300 * MB, "bytes")
    registerMemoryProbe("index records", () => 2_000_000)
    registerMemoryProbe("small buffer", () => 2 * MB, "bytes")
    registerMemoryProbe("empty", () => 0)
    registerMemoryProbe("broken", () => { throw new Error("nope") })
    expect(readMemoryProbes().map((probe) => probe.name)).toEqual(["transcripts", "small buffer", "index records"])
    expect(describeMemoryProbes()).toBe("transcripts=300MB, small buffer=2.0MB, index records=2000000 items")
    expect(describeMemoryProbes(1)).toBe("transcripts=300MB")
  })

  it("a probe can be removed and replaced by name", () => {
    const stop = registerMemoryProbe("a", () => 5)
    registerMemoryProbe("a", () => 9)
    stop() // the older registration must not remove the newer one
    expect(describeMemoryProbes()).toBe("a=9 items")
  })
})

describe("heap watchdog consumers", () => {
  it("adds the largest consumers to the warning above 75%", () => {
    registerMemoryProbe("shared-files index records", () => 3_750_000)
    registerMemoryProbe("active runs: event bytes persisted", () => 40 * MB, "bytes")
    const state = { lastWarnAt: -Infinity }
    const line = heapWatchdogTick(state, { stats: stats(3300), debug: () => undefined, warn: () => undefined, describeOperations: () => "agent runs x1" })
    expect(line).toContain("busy with: agent runs x1")
    expect(line).toContain("largest consumers: active runs: event bytes persisted=40MB, shared-files index records=3750000 items")
  })

  it("a failing consumer report does not lose the warning", () => {
    const line = heapWatchdogTick({ lastWarnAt: -Infinity }, { stats: stats(3300), debug: () => undefined, warn: () => undefined, describeConsumers: () => { throw new Error("x") } })
    expect(line).toContain("WARNING")
    expect(line).not.toContain("largest consumers")
  })

  it("writes the plain line every 3 minutes, but every tick once the heap is growing", () => {
    const debug: string[] = []
    const state: { lastWarnAt: number; lastDebugAt?: number } = { lastWarnAt: -Infinity }
    let now = 1_000_000
    const options = { debug: (line: string) => debug.push(line), warn: () => undefined, now: () => now }
    for (let i = 0; i < 12; i++) { heapWatchdogTick(state, { ...options, stats: stats(1000) }); now += 30_000 }
    expect(debug).toHaveLength(2) // 6 minutes of 30 s ticks
    for (let i = 0; i < 4; i++) { heapWatchdogTick(state, { ...options, stats: stats(2300) }); now += 30_000 }
    expect(debug).toHaveLength(6) // 56% of the limit: every tick
  })
})
