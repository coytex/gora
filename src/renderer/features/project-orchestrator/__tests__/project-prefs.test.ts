import { beforeEach, describe, expect, it, vi } from "vitest"

const store = new Map<string, string>()
vi.mock("../../../lib/profile-storage", () => ({
  profileStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value) },
    removeItem: (key: string) => { store.delete(key) },
  },
}))

const { PINNED_CHATS_KEY, pinnedFirst, readIdSet, toggleId } = await import("../project-prefs")

beforeEach(() => store.clear())

describe("project sidebar prefs", () => {
  it("toggles ids per key and keeps the set stable between reads", () => {
    expect(readIdSet(PINNED_CHATS_KEY).size).toBe(0)
    toggleId(PINNED_CHATS_KEY, "b", true)
    toggleId(PINNED_CHATS_KEY, "a", true)
    const first = readIdSet(PINNED_CHATS_KEY)
    expect([...first]).toEqual(["b", "a"])
    expect(readIdSet(PINNED_CHATS_KEY)).toBe(first)
    toggleId(PINNED_CHATS_KEY, "b", false)
    expect([...readIdSet(PINNED_CHATS_KEY)]).toEqual(["a"])
  })

  it("ignores corrupt storage values", () => {
    store.set(PINNED_CHATS_KEY, "{not json")
    expect(readIdSet(PINNED_CHATS_KEY).size).toBe(0)
    store.set(PINNED_CHATS_KEY, JSON.stringify(["x", 1, null]))
    expect([...readIdSet(PINNED_CHATS_KEY)]).toEqual(["x"])
  })

  it("lists pinned chats first, otherwise keeping order", () => {
    const chats = [{ id: "1" }, { id: "2" }, { id: "3" }]
    expect(pinnedFirst(chats, new Set(["3"])).map((c) => c.id)).toEqual(["3", "1", "2"])
    expect(pinnedFirst(chats, new Set())).toBe(chats)
  })
})
