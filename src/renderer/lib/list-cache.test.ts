import { QueryClient } from "@tanstack/react-query"
import superjson from "superjson"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createServerFolder, isPersistableQuery, LIST_QUERY_OPTIONS, persistListQueries, restoreListCache, serializeListCache } from "./list-cache"

const dirKey = (path?: string) => [["projects", "listServerDirectories"], { input: path ? { path } : undefined, type: "query" }]
const chatKey = [["chats", "get"], { input: { id: "c1" }, type: "query" }]
const listing = (name: string) => ({ currentPath: `/srv/${name}`, items: [{ name: "a", path: `/srv/${name}/a` }] })
const memoryStorage = () => {
  const map = new Map<string, string>()
  return { map, getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) }
}
afterEach(() => { vi.useRealTimers() })

describe("list cache: stale-while-revalidate", () => {
  it("reopening a list is answered from the cache at once, and a stale list refreshes in the background", async () => {
    const client = new QueryClient()
    let calls = 0
    const fetcher = async () => { calls += 1; return listing(`v${calls}`) }
    await client.prefetchQuery({ queryKey: dirKey(), queryFn: fetcher, ...LIST_QUERY_OPTIONS })
    expect(calls).toBe(1)
    // «reopen»: the data is there synchronously, with no waiting for the network
    expect(client.getQueryData(dirKey())).toEqual(listing("v1"))
    // within staleTime a second open does not even fetch
    await client.prefetchQuery({ queryKey: dirKey(), queryFn: fetcher, ...LIST_QUERY_OPTIONS })
    expect(calls).toBe(1)
    // past staleTime: still served from the cache, a refetch runs behind it
    client.getQueryCache().find({ queryKey: dirKey() })!.setState({ dataUpdatedAt: Date.now() - 60_000 })
    const observed = client.getQueryCache().find({ queryKey: dirKey() })!
    expect(observed.isStaleByTime(LIST_QUERY_OPTIONS.staleTime)).toBe(true)
    expect(client.getQueryData(dirKey())).toEqual(listing("v1"))
    await client.fetchQuery({ queryKey: dirKey(), queryFn: fetcher, ...LIST_QUERY_OPTIONS })
    expect(calls).toBe(2)
    expect(client.getQueryData(dirKey())).toEqual(listing("v2"))
  })

  it("keeps lists in memory for a day (a closed dialog does not lose its folders)", () => {
    // changes made from another device show within seconds; the cache serves instantly and refetches behind it
    expect(LIST_QUERY_OPTIONS.staleTime).toBeLessThanOrEqual(5_000)
    expect(LIST_QUERY_OPTIONS.gcTime).toBe(24 * 60 * 60_000)
    expect(typeof LIST_QUERY_OPTIONS.placeholderData).toBe("function")
  })
})

describe("list cache: persistence across restarts", () => {
  it("restores saved lists into a new client with their original age", () => {
    const before = new QueryClient()
    before.setQueryData(dirKey(), listing("top"), { updatedAt: Date.now() - 5_000 })
    before.setQueryData(dirKey("/srv/a"), listing("a"))
    const raw = serializeListCache(before)!
    const after = new QueryClient()
    expect(restoreListCache(after, raw)).toBe(2)
    expect(after.getQueryData(dirKey())).toEqual(listing("top"))
    expect(after.getQueryState(dirKey())!.dataUpdatedAt).toBeLessThan(Date.now() - 4_000)
  })

  it("never writes transcripts, messages or anything outside the allowlist", () => {
    const client = new QueryClient()
    client.setQueryData(dirKey(), listing("top"))
    client.setQueryData(chatKey, { messages: ["SECRET TRANSCRIPT"] })
    client.setQueryData([["vault", "reveal"], { input: {}, type: "query" }], { token: "SECRET TOKEN" })
    const raw = serializeListCache(client)!
    expect(raw).not.toContain("SECRET")
    expect(isPersistableQuery(client.getQueryCache().find({ queryKey: chatKey })!)).toBe(false)
  })

  it("a failed or empty query is not saved", () => {
    const client = new QueryClient()
    void client.fetchQuery({ queryKey: dirKey("/x"), queryFn: async () => { throw new Error("boom") }, retry: false }).catch(() => {})
    expect(serializeListCache(client)).toBeNull()
  })

  it("stays under the size cap, keeping the newest lists", () => {
    const client = new QueryClient()
    const big = (n: number) => ({ rows: "x".repeat(n) })
    client.setQueryData(dirKey("/old"), big(400), { updatedAt: Date.now() - 10_000 })
    client.setQueryData(dirKey("/new"), big(400), { updatedAt: Date.now() })
    const raw = serializeListCache(client, Date.now(), 700)!
    const kept = (superjson.parse(raw) as { queries: Array<{ queryKey: unknown[] }> }).queries
    expect(kept).toHaveLength(1)
    expect(JSON.stringify(kept[0]!.queryKey)).toContain("/new")
    expect(raw.length).toBeLessThanOrEqual(700)
  })

  it("drops entries older than a day and ignores a corrupted snapshot", () => {
    const old = new QueryClient()
    old.setQueryData(dirKey(), listing("top"), { updatedAt: Date.now() - 2 * 24 * 60 * 60_000 })
    const raw = serializeListCache(old)!
    expect(restoreListCache(new QueryClient(), raw)).toBe(0)
    expect(restoreListCache(new QueryClient(), "{not json")).toBe(0)
    expect(restoreListCache(new QueryClient(), JSON.stringify({ v: 2, queries: [] }))).toBe(0)
  })

  it("saves behind a throttle after a list arrives, restores on the next start, and survives broken storage", () => {
    vi.useFakeTimers()
    const storage = memoryStorage()
    const client = new QueryClient()
    const stop = persistListQueries(client, "p:rq", storage, { throttleMs: 100 })
    client.setQueryData(dirKey(), listing("top"))
    client.setQueryData(dirKey("/srv/a"), listing("a"))
    expect(storage.map.size).toBe(0)
    vi.advanceTimersByTime(150)
    expect(storage.map.has("p:rq")).toBe(true)
    stop()
    const next = new QueryClient()
    persistListQueries(next, "p:rq", storage)()
    expect(next.getQueryData(dirKey("/srv/a"))).toEqual(listing("a"))
    const broken = { getItem: () => { throw new Error("blocked") }, setItem: () => { throw new Error("full") }, removeItem: () => {} }
    const third = new QueryClient()
    const stopBroken = persistListQueries(third, "p:rq", broken, { throttleMs: 10 })
    third.setQueryData(dirKey(), listing("top"))
    expect(() => { vi.advanceTimersByTime(50); stopBroken() }).not.toThrow()
    expect(persistListQueries(third, "k", null)).toBeTypeOf("function")
  })
})

describe("list cache: invalidation", () => {
  it("createServerFolder invalidates the listings only after the folder exists", async () => {
    const order: string[] = []
    await createServerFolder({ mkdir: async () => { order.push("mkdir") }, invalidate: async () => { order.push("invalidate") } })
    expect(order).toEqual(["mkdir", "invalidate"])
    const invalidate = vi.fn()
    await expect(createServerFolder({ mkdir: async () => { throw new Error("exists") }, invalidate })).rejects.toThrow("exists")
    expect(invalidate).not.toHaveBeenCalled()
  })

  it("after mkdir the parent listing in the cache is stale and is fetched again", async () => {
    const client = new QueryClient()
    let rows = ["a"]
    const fetcher = async () => ({ items: [...rows] })
    await client.fetchQuery({ queryKey: dirKey("/srv/ws"), queryFn: fetcher, ...LIST_QUERY_OPTIONS })
    const observer = client.getQueryCache().find({ queryKey: dirKey("/srv/ws") })!
    // an active observer, as the open dialog has
    const unsubscribe = client.getQueryCache().subscribe(() => {})
    await createServerFolder({
      mkdir: async () => { rows = ["a", "b"] },
      invalidate: () => client.invalidateQueries({ queryKey: [["projects", "listServerDirectories"]], refetchType: "none" }),
    })
    expect(observer.state.isInvalidated).toBe(true)
    await client.fetchQuery({ queryKey: dirKey("/srv/ws"), queryFn: fetcher, ...LIST_QUERY_OPTIONS })
    expect(client.getQueryData(dirKey("/srv/ws"))).toEqual({ items: ["a", "b"] })
    unsubscribe()
  })
})
