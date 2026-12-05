import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import { beforeEach, describe, expect, it, vi } from "vitest"
import * as schema from "../../db/schema"
import { boardColumns, boardTasks, boards, calendarEvents, diaryEntries, financeAccounts, goals, habitLogs, habits, people, reminders } from "../../db/schema"
import { writeModulesConfig, resetModulesConfigCache } from "../../modules/config"
import type { ModuleId } from "../../../../shared/modules"

let sqlite: Database.Database
let db: ReturnType<typeof drizzle<typeof schema>>
vi.mock("../../db", async (orig) => ({ ...(await orig<object>()), getDatabase: () => db, getSqlite: () => sqlite, isDatabaseOpen: () => true }))
vi.mock("../broadcast", () => ({ broadcastLifeChanged: () => {} }))
vi.mock("../../runs/registry", () => ({ getRunRegistry: () => ({ listActive: () => [] }) }))
vi.mock("../turn-context", () => ({ ownerTimeZone: () => "Europe/Moscow" }))

const { getTodayOverview } = await import("../today-overview")
const { buildTodayDigest } = await import("../habits")
const { lifeOverview, onThisDay } = await import("../diary")
const { nightlyTick } = await import("../day-analytics")
const { setOneShotLlmForTests, LlmUnavailableError } = await import("../hub-llm")
const { createReminderService } = await import("../../reminders/service")
const { calendarRouter } = await import("../../trpc/routers/calendar")
const { createHeadlessContext } = await import("../../trpc")

const day = { today: "2026-10-24", startMs: Date.parse("2026-10-23T21:00:00Z"), endMs: Date.parse("2026-10-24T20:59:59Z") }
const turnOff = (...ids: ModuleId[]) => writeModulesConfig({ modules: Object.fromEntries(ids.map((id) => [id, "off"])) }, sqlite)

beforeEach(() => {
  setOneShotLlmForTests(async () => { throw new LlmUnavailableError("test") })
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-24T16:00:00Z") })
  sqlite = new Database(":memory:")
  db = drizzle(sqlite, { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
  resetModulesConfigCache()
  db.insert(habits).values({ id: "run", name: "Пробежка", type: "good" }).run()
  db.insert(habitLogs).values({ habitId: "run", date: "2026-10-24" }).run()
  db.insert(goals).values({ id: "g", title: "100 км", currentValue: 40, targetValue: 100 }).run()
  db.insert(people).values([
    { id: "ann", name: "Аня", relationship: "friend", nextFollowUpAt: new Date("2026-10-20T09:00:00Z") },
  ]).run()
  db.insert(diaryEntries).values({ title: "День", content: "Пробежал 5 км", createdAt: new Date("2026-10-24T10:00:00Z") }).run()
  db.insert(calendarEvents).values({ title: "Концерт", startAt: new Date("2026-10-29T16:00:00Z") }).run()
  db.insert(financeAccounts).values({ id: "acc", name: "Карта", currency: "RUB", balance: 500 }).run()
  db.insert(boards).values({ id: "b", title: "Доска" }).run()
  db.insert(boardColumns).values({ id: "c", boardId: "b", title: "Todo" }).run()
  db.insert(boardTasks).values({ id: "t", boardId: "b", columnId: "c", title: "Задача", dueDate: new Date("2026-10-26T10:00:00Z") }).run()
})

describe("today overview with modules off", () => {
  it("everything on: the baseline has data for every part", async () => {
    const o = await getTodayOverview(day)
    expect(o.habits).toHaveLength(1)
    expect(o.goals).toHaveLength(1)
    expect(o.people.followUps).toHaveLength(1)
    expect(o.lastDiary).not.toBeNull()
    expect(o.money).not.toBeNull()
    expect(o.weekAhead.map((i) => i.kind)).toEqual(expect.arrayContaining(["event", "task"]))
  })

  it("growth off: no habits, goals, ring share or their tips", async () => {
    turnOff("growth")
    const o = await getTodayOverview(day)
    expect(o.habits).toEqual([])
    expect(o.goals).toEqual([])
    expect(o.milestone).toBeNull()
    expect(o.ring.habits).toEqual({ done: 0, total: 0 })
    expect(o.tips.some((t) => t.kind === "goal" || t.kind === "habit")).toBe(false)
    expect(buildTodayDigest().habitsDue).toEqual([])
  })

  it("people, spaces, finance, boards and calendar off: their parts are empty", async () => {
    turnOff("people", "spaces", "finance", "boards", "calendar")
    const o = await getTodayOverview(day)
    expect(o.people).toEqual({ followUps: [], birthdays: [] })
    expect(o.peopleSuggested).toEqual([])
    expect(o.lastDiary).toBeNull()
    expect(o.recap.diaryWritten).toBe(false)
    expect(o.money).toBeNull()
    expect(o.ring.tasks).toEqual({ done: 0, total: 0 })
    expect(o.weekAhead.filter((i) => i.kind !== "reminder")).toEqual([])
    expect(o.tips.some((t) => ["people", "diary", "calendar"].includes(t.kind))).toBe(false)
    // The data stays: turning a module on again brings it back.
    writeModulesConfig({ modules: { people: "on", spaces: "on" } }, sqlite)
    const back = await getTodayOverview(day)
    expect(back.people.followUps).toHaveLength(1)
    expect(back.lastDiary).not.toBeNull()
  })

  it("the diary overview and on-this-day are empty while spaces is off", () => {
    expect(lifeOverview(30).entryCount).toBe(1)
    turnOff("spaces")
    expect(lifeOverview(30)).toMatchObject({ heatmap: [], writingStreak: 0, entryCount: 0 })
    expect(onThisDay(new Date("2026-10-24T10:00:00Z"))).toEqual([])
    expect(buildTodayDigest().diaryStreak).toBe(0)
  })
})

describe("background jobs and notification feeds", () => {
  it("the nightly analytics tick does nothing while analytics is off and runs again when it is back on", async () => {
    // 03:00 Moscow on the 25th, yesterday has no analytics yet: the tick would generate it.
    const now = Date.parse("2026-10-25T00:00:00Z")
    turnOff("analytics")
    expect(await nightlyTick(now)).toBeNull()
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM hub_runtime WHERE key LIKE 'day_analytics:%'").get()).toEqual({ n: 0 })
    writeModulesConfig({ modules: { analytics: "on" } }, sqlite)
    expect(await nightlyTick(now)).not.toBeNull()
  })

  it("reminders keep working; finance payment reminders and calendar alerts leave the notification feed", () => {
    db.update(calendarEvents).set({ alertMinutes: 10 }).run()
    db.insert(reminders).values([
      { id: "plain", title: "Позвонить", dueAt: new Date("2026-10-26T10:00:00Z") },
      { id: "pay", title: "Платёж", dueAt: new Date("2026-10-26T11:00:00Z"), liabilityId: "l1", source: "finance" },
    ]).run()
    const service = createReminderService(() => db as never)
    const feed = () => service.upcoming({ from: Date.parse("2026-10-24T00:00:00Z"), to: Date.parse("2026-10-30T00:00:00Z") }).map((i) => `${i.kind}:${i.id}`)
    expect(feed()).toEqual(expect.arrayContaining(["reminder:plain", "reminder:pay", "event:" + db.select().from(calendarEvents).get()!.id]))
    turnOff("finance", "calendar")
    expect(feed()).toEqual(["reminder:plain"])
  })

  it("calendar.entriesList leaves out events while calendar is off (and tasks while boards is off)", async () => {
    const list = () => calendarRouter.createCaller(createHeadlessContext("test")).entriesList({})
    expect((await list()).map((e) => e.kind).sort()).toEqual(["boardTask", "event"])
    turnOff("calendar")
    expect((await list()).map((e) => e.kind)).toEqual(["boardTask"])
    turnOff("calendar", "boards")
    expect(await list()).toEqual([])
  })
})
