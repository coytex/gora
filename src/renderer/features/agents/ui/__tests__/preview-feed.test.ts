import { describe, expect, it, vi } from "vitest"
import { FEED_LIMIT, mergeEntries, PreviewFeed } from "../preview-feed"

const entry = (id: number, text = String(id)) => ({ id, ts: id, level: "log" as const, text })

describe("preview feed", () => {
  it("merges by id: an update replaces, a new id is appended in order", () => {
    const merged = mergeEntries([entry(1), entry(2)], [entry(2, "changed"), entry(3)])
    expect(merged.map((e) => e.text)).toEqual(["1", "changed", "3"])
  })

  it("keeps at most the newest 200", () => {
    const many = Array.from({ length: FEED_LIMIT + 30 }, (_, i) => entry(i + 1))
    const merged = mergeEntries([], many)
    expect(merged).toHaveLength(FEED_LIMIT)
    expect(merged[0].id).toBe(31)
  })

  it("is an external store: subscribers hear changes, snapshots are stable until then", () => {
    const feed = new PreviewFeed()
    const listener = vi.fn()
    const off = feed.subscribe(listener)
    const first = feed.get("console")
    expect(feed.get("console")).toBe(first)
    feed.upsert("console", [entry(1)])
    expect(listener).toHaveBeenCalledTimes(1)
    expect(feed.get("console")).not.toBe(first)
    feed.set("console", [])
    expect(feed.get("console")).toEqual([])
    off()
    feed.reset()
    expect(listener).toHaveBeenCalledTimes(2)
  })
})
