import { describe, expect, it } from "vitest"
import { pinnedKey, readPinnedChats, togglePinnedChat } from "../pins"
import { autoArchiveNote } from "../auto-archive-note"

describe("pinned board chats", () => {
  it("reads every project's list under the key the board always used and survives broken storage", () => {
    const store = new Map<string, string>([[pinnedKey("a"), '["c1","c2"]'], [pinnedKey("b"), "not json"], [pinnedKey("c"), '["c3",7]']])
    expect([...readPinnedChats(["a", "b", "c", "d"], (key) => store.get(key) ?? null)].sort()).toEqual(["c1", "c2", "c3"])
    expect(pinnedKey("a")).toBe("agent-pinned-chats-a")
  })

  it("toggles one chat inside its own project's list", () => {
    const store = new Map<string, string>([[pinnedKey("a"), '["c1"]'], [pinnedKey("b"), '["x"]']])
    const read = (key: string) => store.get(key) ?? null
    const write = (key: string, value: string) => void store.set(key, value)
    expect(togglePinnedChat("a", "c2", read, write)).toBe(true)
    expect(JSON.parse(store.get(pinnedKey("a"))!)).toEqual(["c1", "c2"])
    expect(togglePinnedChat("a", "c1", read, write)).toBe(false)
    expect(JSON.parse(store.get(pinnedKey("a"))!)).toEqual(["c2"])
    expect(JSON.parse(store.get(pinnedKey("b"))!)).toEqual(["x"])
  })
})

describe("the auto-archive line", () => {
  const NOW = 1_000_000_000_000
  const H = 3_600_000
  it("says nothing when it is off, unknown, or has nothing to say", () => {
    expect(autoArchiveNote(null, NOW)).toBeNull()
    expect(autoArchiveNote({ days: null, last: { at: NOW, count: 3 }, upcoming: { count: 2, at: NOW + H } }, NOW)).toBeNull()
    expect(autoArchiveNote({ days: 7, last: null, upcoming: null }, NOW)).toBeNull()
    expect(autoArchiveNote({ days: 7, last: { at: NOW - 3 * 24 * H, count: 4 }, upcoming: null }, NOW)).toBeNull()
  })

  it("reports what it archived in the last day before what is coming", () => {
    expect(autoArchiveNote({ days: 7, last: { at: NOW - 2 * H, count: 5 }, upcoming: { count: 2, at: NOW + 5 * H } }, NOW)).toEqual({ kind: "archived", count: 5 })
  })

  it("announces the coming ones with the time left", () => {
    const status = (left: number) => ({ days: 7, last: null, upcoming: { count: 2, at: NOW + left } })
    expect(autoArchiveNote(status(-H), NOW)).toEqual({ kind: "upcoming", count: 2, when: { unit: "soon" } })
    expect(autoArchiveNote(status(5 * H + 1), NOW)).toEqual({ kind: "upcoming", count: 2, when: { unit: "hours", n: 6 } })
    expect(autoArchiveNote(status(3 * 24 * H), NOW)).toEqual({ kind: "upcoming", count: 2, when: { unit: "days", n: 3 } })
  })

  it("falls back to the all-time total when nothing is recent or coming", () => {
    expect(autoArchiveNote({ days: 7, last: { at: NOW - 3 * 24 * H, count: 4 }, upcoming: null, total: 72 }, NOW)).toEqual({ kind: "total", count: 72 })
    expect(autoArchiveNote({ days: 7, last: null, upcoming: null, total: 0 }, NOW)).toBeNull()
  })
})
