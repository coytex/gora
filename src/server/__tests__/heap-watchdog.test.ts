import { describe, expect, it } from "vitest"
import { activeOperations, beginOperation } from "../../main/lib/active-ops"
import { heapWatchdogTick } from "../heap-watchdog"

const MB = 1048576
const stats = (used: number) => () => ({ usedHeap: used * MB, heapLimit: 4096 * MB, rss: 3000 * MB, external: 10 * MB })

describe("heap watchdog", () => {
  it("logs the heap at debug level and stays quiet below 75%", () => {
    const debug: string[] = []
    const warn: string[] = []
    const state = { lastWarnAt: -Infinity }
    expect(heapWatchdogTick(state, { stats: stats(1000), debug: (l) => debug.push(l), warn: (l) => warn.push(l) })).toBeNull()
    expect(debug[0]).toContain("heapUsed 1000MB of 4096MB (24%)")
    expect(warn).toEqual([])
  })

  it("warns above 75% with the active operations, and not more often than every minute", () => {
    const warn: string[] = []
    const state = { lastWarnAt: -Infinity }
    let now = 1_000_000
    const options = { stats: stats(3200), debug: () => undefined, warn: (l: string) => warn.push(l), now: () => now, describeOperations: () => "query chats.getSubChat x2 (oldest 12s)" }
    const line = heapWatchdogTick(state, options)
    expect(line).toContain("WARNING")
    expect(line).toContain("78%")
    expect(line).toContain("busy with: query chats.getSubChat x2 (oldest 12s)")
    now += 30_000
    expect(heapWatchdogTick(state, options)).toBeNull()
    now += 31_000
    expect(heapWatchdogTick(state, options)).not.toBeNull()
    expect(warn).toHaveLength(2)
  })

  it("lists running operations grouped by name, the longest first, and forgets finished ones", () => {
    const endA = beginOperation("query a", () => 1000)
    const endA2 = beginOperation("query a", () => 3000)
    const endB = beginOperation("mutation b", () => 5000)
    const list = activeOperations(8, 10_000)
    expect(list.map((op) => [op.name, op.count, op.oldestMs])).toEqual([
      ["query a", 2, 9000],
      ["mutation b", 1, 5000],
    ])
    endA()
    endA2()
    endB()
    expect(activeOperations(8, 10_000)).toEqual([])
  })
})
