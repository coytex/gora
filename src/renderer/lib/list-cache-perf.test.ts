import { QueryClient } from "@tanstack/react-query"
import superjson from "superjson"
import { afterEach, describe, expect, it, vi } from "vitest"
import { listCacheSignature, persistListQueries, serializeListCache, type PersistStorage } from "./list-cache"

const key = (n: number) => [["projects", "list"], { input: { n }, type: "query" }]
const filled = (count: number, rows = 5) => {
  const client = new QueryClient()
  for (let i = 0; i < count; i++) client.setQueryData(key(i), Array.from({ length: rows }, (_, r) => ({ id: `${i}-${r}`, name: "x".repeat(40) })), { updatedAt: 1_000 + i })
  return client
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe("list cache serialisation cost", () => {
  it("stringifies each entry once plus one final snapshot, not the cumulative snapshot per entry", () => {
    const client = filled(40)
    const spy = vi.spyOn(superjson, "stringify")
    const json = serializeListCache(client, 5)
    expect(json).not.toBeNull()
    expect(spy.mock.calls.length).toBeLessThanOrEqual(40 + 2)
    expect(superjson.parse<{ queries: unknown[] }>(json!).queries).toHaveLength(40)
  })

  it("still drops the oldest entries to stay under the byte limit, newest first", () => {
    const client = filled(30)
    const full = serializeListCache(client, 5)!
    const limit = Math.floor(full.length / 2)
    const json = serializeListCache(client, 5, limit)!
    expect(json.length).toBeLessThanOrEqual(limit)
    const queries = superjson.parse<{ queries: Array<{ updatedAt: number }> }>(json).queries
    expect(queries.length).toBeGreaterThan(0)
    expect(queries.length).toBeLessThan(30)
    expect(queries[0]!.updatedAt).toBe(1_029)
    expect(serializeListCache(client, 5, 10)).toBeNull()
  })
})

describe("list cache storage writes", () => {
  it("does not rewrite storage while nothing the snapshot holds has changed", () => {
    vi.useFakeTimers()
    const client = filled(2)
    const store = new Map<string, string>()
    const storage: PersistStorage = { getItem: (k) => store.get(k) ?? null, setItem: vi.fn((k: string, v: string) => { store.set(k, v) }), removeItem: (k) => { store.delete(k) } }
    const stop = persistListQueries(client, "k", storage, { throttleMs: 100 })
    client.setQueryData(key(9), [{ id: "n" }], { updatedAt: 5_000 })
    vi.advanceTimersByTime(150)
    expect(storage.setItem).toHaveBeenCalledTimes(1)
    // a refetch-style event with identical data and timestamps (state flip only) must not write again
    client.getQueryCache().find({ queryKey: key(9) })!.setState({ fetchStatus: "fetching" } as never)
    vi.advanceTimersByTime(150)
    expect(storage.setItem).toHaveBeenCalledTimes(1)
    expect(listCacheSignature(client)).toContain("@5000")
    client.setQueryData(key(10), [{ id: "m" }], { updatedAt: 6_000 })
    vi.advanceTimersByTime(150)
    expect(storage.setItem).toHaveBeenCalledTimes(2)
    stop()
  })
})
