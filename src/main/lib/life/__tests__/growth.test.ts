import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import { beforeEach, describe, expect, it, vi } from "vitest"
import * as schema from "../../db/schema"
import { habitLogs, habits } from "../../db/schema"

let sqlite: Database.Database
let db: ReturnType<typeof drizzle<typeof schema>>
vi.mock("../../db", async (orig) => ({ ...(await orig<object>()), getDatabase: () => db, getSqlite: () => sqlite, isDatabaseOpen: () => true }))
vi.mock("../broadcast", () => ({ broadcastLifeChanged: () => {} }))
vi.mock("../../runs/registry", () => ({ getRunRegistry: () => ({ listActive: () => [] }) }))

const goals = await import("../goals")
const { getGrowth } = await import("../growth")
const { handleGoalsTool } = await import("../mcp-handlers")
const parse = (r: { content: { text: string }[] }) => JSON.parse(r.content[0]!.text)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-24T12:00:00Z") })
  sqlite = new Database(":memory:")
  db = drizzle(sqlite, { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
})

describe("«Рост»: goals with their habits", () => {
  it("groups habits under goals, keeps one goal per habit, lists unlinked and paused habits, counts today", () => {
    db.insert(habits).values([
      { id: "run", name: "Пробежка", type: "good", sortOrder: 1, schedule: "[1,3,5]", reminderTime: "08:00" },
      { id: "read", name: "Читать", type: "good", sortOrder: 0 },
      { id: "nap", name: "Сон днём", type: "good", isActive: 0, sortOrder: 2 },
      { id: "gone", name: "Архив", type: "good", isActive: 0, archivedAt: new Date() },
      { id: "sugar", name: "Сахар", type: "bad" },
    ]).run()
    db.insert(habitLogs).values({ habitId: "read", date: "2026-10-24" }).run()
    const marathon = goals.createGoal({ title: "Марафон" }).goal
    const books = goals.createGoal({ title: "Книги" }).goal
    goals.linkHabit("run", marathon.id)
    goals.linkHabit("read", marathon.id)
    goals.linkHabit("read", books.id) // moves, never duplicates

    const g = getGrowth({ today: "2026-10-24" }) // Saturday
    expect(g.goals.map((x) => [x.title, x.habits.map((h) => h.id)])).toEqual([["Марафон", ["run"]], ["Книги", ["read"]]])
    expect(g.looseHabits.map((h) => [h.id, h.paused])).toEqual([["nap", true]])
    expect(g.goals[0]!.habits[0]).toMatchObject({ scheduleDays: [1, 3, 5], reminderTime: "08:00", dueToday: false, month: expect.any(Array) })
    // Saturday: «Пробежка» isn't scheduled, «Сон днём» is paused → only «Читать» is due, and it's done.
    expect(g.today).toEqual({ done: 1, total: 1 })

    goals.linkHabit("read", null)
    expect(getGrowth({ today: "2026-10-24" }).looseHabits.map((h) => h.id)).toEqual(["read", "nap"])
    expect(() => goals.linkHabit("missing", books.id)).toThrow("Привычка не найдена")
  })

  it("«по привычкам» progress = done scheduled days over scheduled days in 28 days", () => {
    db.insert(habits).values({ id: "run", name: "Пробежка", type: "good" }).run()
    db.insert(habitLogs).values(["2026-10-24", "2026-10-23", "2026-10-22", "2026-10-21", "2026-10-20", "2026-10-19", "2026-10-18"].map((date) => ({ habitId: "run", date }))).run()
    const goal = goals.createGoal({ title: "Форма", progressMode: "habits" }).goal
    expect(goal.progress).toBeNull() // no habits yet → nothing to measure
    goals.linkHabit("run", goal.id)
    expect(goals.listGoals()[0]!.progress).toBe(25) // 7 of 28 days
    expect(goals.habitConsistency([{ schedule: [], dates: new Set() }], "2026-10-24")).toBeNull()
  })

  it("hub tool: «привяжи привычку к цели» by names, and unlink", async () => {
    db.insert(habits).values({ id: "run", name: "Пробежка", type: "good" }).run()
    goals.createGoal({ title: "Пробежать марафон" })
    expect(parse(await handleGoalsTool({ action: "link_habit", habitName: "пробежка", goalTitle: "марафон" }))).toEqual({ habit: "Пробежка", goal: "Пробежать марафон" })
    expect(getGrowth({ today: "2026-10-24" }).goals[0]!.habits.map((h) => h.id)).toEqual(["run"])
    expect(parse(await handleGoalsTool({ action: "unlink_habit", habitName: "Пробежка" }))).toEqual({ habit: "Пробежка", goal: null })
    const missing = await handleGoalsTool({ action: "link_habit", habitName: "йога", goalTitle: "марафон" })
    expect(JSON.stringify(missing)).toContain("Привычка не найдена")
  })
})
