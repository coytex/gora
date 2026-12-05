import { describe, expect, it } from "vitest"
import { dueNow, loadFired, nextDueIn, notificationKey, notificationText, saveFired, type FeedItem } from "../reminder-schedule"

const now = Date.parse("2026-10-23T12:00:00Z")
const items: FeedItem[] = [
  { kind: "reminder", id: "a", title: "Врач", notes: null, at: now - 60_000 },
  { kind: "reminder", id: "old", title: "Давно", notes: null, at: now - 3_600_000 },
  { kind: "event", id: "e", title: "Встреча", notes: null, at: now + 120_000, startAt: now + 15 * 60_000 + 120_000, alertMinutes: 15 },
]

describe("reminder schedule", () => {
  it("fires due items once and not stale ones", () => {
    expect(dueNow(items, now, new Set()).map((i) => i.id)).toEqual(["a"])
    expect(dueNow(items, now, new Set([notificationKey(items[0]!)]))).toEqual([])
    expect(nextDueIn(items, now, new Set())).toBe(120_000)
  })

  it("words notifications and remembers fired keys", () => {
    expect(notificationText(items[0]!)).toEqual({ title: "Напоминание", body: "Врач" })
    expect(notificationText(items[2]!).body).toMatch(/^Событие через 15 мин, в \d{2}:\d{2}$/)
    const fired = loadFired(saveFired(new Set(["x", "y"])))
    expect([...fired]).toEqual(["x", "y"])
    expect(loadFired("{bad")).toEqual(new Set())
  })
})
