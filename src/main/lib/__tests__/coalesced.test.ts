import { describe, expect, it } from "vitest"
import { CoalescedCache } from "../coalesced"

const gate = () => {
  let open!: (value: number) => void
  const promise = new Promise<number>((resolve) => (open = resolve))
  return { promise, open }
}

describe("CoalescedCache", () => {
  it("overlapping calls share one computation", async () => {
    const cache = new CoalescedCache<number>({ ttlMs: 1000 })
    let runs = 0
    const g = gate()
    const compute = () => {
      runs += 1
      return g.promise
    }
    const calls = [cache.get("k", compute), cache.get("k", compute), cache.get("k", compute)]
    g.open(7)
    expect(await Promise.all(calls)).toEqual([7, 7, 7])
    expect(runs).toBe(1)
  })

  it("reuses an answer for the ttl, then computes again", async () => {
    let clock = 0
    const cache = new CoalescedCache<number>({ ttlMs: 1000, now: () => clock })
    let runs = 0
    const compute = async () => ++runs
    expect(await cache.get("k", compute)).toBe(1)
    clock = 999
    expect(await cache.get("k", compute)).toBe(1)
    clock = 1000
    expect(await cache.get("k", compute)).toBe(2)
    expect(await cache.get("other", compute)).toBe(3)
  })

  it("invalidate drops the answer and a computation that was running", async () => {
    const cache = new CoalescedCache<number>({ ttlMs: 60_000 })
    let runs = 0
    expect(await cache.get("k", async () => ++runs)).toBe(1)
    cache.invalidate()
    expect(await cache.get("k", async () => ++runs)).toBe(2)
    // A computation started before the invalidation does not fill the cache with its old answer
    const g = gate()
    const old = cache.get("slow", () => g.promise)
    cache.invalidate()
    g.open(99)
    expect(await old).toBe(99)
    expect(cache.peek("slow")).toBeUndefined()
    expect(await cache.get("slow", async () => 5)).toBe(5)
  })

  it("past the time budget it answers with the last known value and the computation fills the cache", async () => {
    let clock = 0
    const cache = new CoalescedCache<number>({ ttlMs: 10, budgetMs: 20, now: () => clock })
    expect(await cache.get("k", async () => 1, 0)).toBe(1)
    clock = 100
    const g = gate()
    const started = Date.now()
    expect(await cache.get("k", () => g.promise, 0)).toBe(1)
    expect(Date.now() - started).toBeLessThan(1000)
    // The scan is still going on: another call joins it instead of starting a second one
    expect(cache.inFlight).toBe(1)
    let second = 0
    const joined = cache.get("k", async () => ++second, 0)
    g.open(2)
    expect(await joined).toBe(2)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(second).toBe(0)
    expect(cache.peek("k")).toBe(2)
    expect(cache.inFlight).toBe(0)
  })

  it("uses the fallback when nothing is known yet, and a failed scan falls back to the last answer", async () => {
    const cache = new CoalescedCache<number[]>({ ttlMs: 0, budgetMs: 10 })
    const g = gate()
    expect(await cache.get("k", () => g.promise.then((n) => [n]), [])).toEqual([])
    g.open(3)
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(await cache.get("k", async () => Promise.reject(new Error("boom")), [])).toEqual([3])
    const empty = new CoalescedCache<number>({ ttlMs: 0 })
    await expect(empty.get("k", async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom")
  })
  it("an answer that a change overtook still becomes the last known one (no starvation under constant changes)", async () => {
    const cache = new CoalescedCache<number[]>({ ttlMs: 1000, budgetMs: 10 })
    const g = gate()
    expect(await cache.get("k", () => g.promise.then((n) => [n]), [])).toEqual([])
    cache.invalidate()
    g.open(7)
    await new Promise((resolve) => setTimeout(resolve, 5))
    // not fresh (a change came), but the next slow call answers with it instead of the empty fallback
    expect(cache.peek("k")).toBeUndefined()
    const g2 = gate()
    expect(await cache.get("k", () => g2.promise.then((n) => [n]), [])).toEqual([7])
  })
})
