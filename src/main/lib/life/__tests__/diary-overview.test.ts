import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import * as schema from "../../db/schema"
import { contentSpaces, diaryEntries, diaryFolders } from "../../db/schema"

let sqlite: Database.Database
let db: ReturnType<typeof drizzle<typeof schema>>
vi.mock("../../db", async (orig) => ({ ...(await orig<object>()), getDatabase: () => db, getSqlite: () => sqlite, isDatabaseOpen: () => true }))
vi.mock("../broadcast", () => ({ broadcastLifeChanged: () => {} }))

const { lifeOverview, onThisDay, listDiaryEntries } = await import("../diary")
const { buildTodayDigest } = await import("../habits")

// Local-time dates: the code under test buckets days with local getters / strftime 'localtime'.
const NOW = new Date(2026, 9, 24, 12, 0, 0)
const at = (daysAgo: number, hour = 12) => new Date(2026, 9, 24 - daysAgo, hour, 0, 0)
const ymd = (daysAgo: number) => {
  const d = at(daysAgo)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

function entry(id: string, createdAt: Date, extra: Partial<typeof diaryEntries.$inferInsert> = {}) {
  db.insert(diaryEntries).values({ id, title: id, content: "text", createdAt, ...extra }).run()
}

/** Seeds one page per "excluded" reason; each is the only page on its day. */
function seedExcluded(days: { deleted: number; otherSpace: number; hidden: number }) {
  db.insert(contentSpaces).values({ id: "docs", name: "Docs" }).run()
  db.insert(diaryFolders).values([
    { id: "hidden", name: "Hidden", hiddenFromList: 1 },
    { id: "hidden-child", name: "Child of hidden", parentId: "hidden" },
  ]).run()
  entry("deleted", at(days.deleted), { deletedAt: new Date(2026, 9, 24) })
  entry("other-space", at(days.otherSpace), { spaceId: "docs" })
  entry("in-hidden-folder", at(days.hidden), { folderId: "hidden-child" })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW })
  sqlite = new Database(":memory:")
  db = drizzle(sqlite, { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
})
afterEach(() => {
  vi.useRealTimers()
  sqlite.close()
})

describe("diary lifeOverview", () => {
  it("deleted pages, other spaces and hidden folders neither count nor bridge days of the writing streak", () => {
    entry("today", at(0), { mood: 4 })
    entry("yesterday", at(1))
    seedExcluded({ deleted: 2, otherSpace: 3, hidden: 4 })
    entry("last-week", at(5))

    const overview = lifeOverview(30)
    // Before the fix every page counted: a 6-day streak and 6 entries.
    expect(overview.writingStreak).toBe(2)
    expect(overview.entryCount).toBe(3)
    expect(overview.heatmap.map((h) => h.date)).toEqual([ymd(5), ymd(1), ymd(0)])
    expect(overview.heatmap.find((h) => h.date === ymd(0))).toMatchObject({ count: 1, moodAvg: 4 })
  })

  it("a streak made only of deleted or other-space pages is zero", () => {
    seedExcluded({ deleted: 0, otherSpace: 1, hidden: 2 })
    expect(lifeOverview(30)).toMatchObject({ writingStreak: 0, entryCount: 0, heatmap: [] })
  })

  it("counts exactly the pages the diary list shows for the default space", () => {
    entry("a", at(0))
    entry("b", at(0, 9))
    entry("c", at(6))
    entry("old", at(60))
    seedExcluded({ deleted: 0, otherSpace: 1, hidden: 2 })

    const since = new Date(NOW)
    since.setDate(since.getDate() - 30)
    const listed = listDiaryEntries({ spaceId: "diary-default", limit: 1000 }).filter((row) => row.createdAt! >= since)
    expect(listed.map((row) => row.id).sort()).toEqual(["a", "b", "c"])
    expect(lifeOverview(30).entryCount).toBe(listed.length)
  })

  it("feeds the hub digest's diary streak with the same filtered count", () => {
    entry("today", at(0))
    entry("yesterday", at(1))
    seedExcluded({ deleted: 2, otherSpace: 3, hidden: 4 })
    expect(buildTodayDigest().diaryStreak).toBe(2)
  })
})

describe("diary onThisDay", () => {
  it("returns earlier years' diary pages for the day, never deleted, other-space or hidden-folder ones", () => {
    const on = (year: number, day = 24) => new Date(year, 9, day, 10, 0, 0)
    entry("real-2025", on(2025))
    entry("real-2024", on(2024))
    entry("other-day", on(2025, 25))
    entry("same-year", on(2026))
    entry("deleted", on(2025), { deletedAt: new Date(2026, 0, 5) })
    db.insert(contentSpaces).values({ id: "docs", name: "Docs" }).run()
    entry("other-space", on(2025), { spaceId: "docs" })
    db.insert(diaryFolders).values({ id: "hidden", name: "Hidden", hiddenFromList: 1 }).run()
    entry("in-hidden-folder", on(2025), { folderId: "hidden" })

    expect(onThisDay(new Date(2026, 9, 24)).map((row) => row.id).sort()).toEqual(["real-2024", "real-2025"])
  })
})
