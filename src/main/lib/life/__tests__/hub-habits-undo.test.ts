import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import { beforeEach, describe, expect, it, vi } from "vitest"
import * as schema from "../../db/schema"
import { habitLogs } from "../../db/schema"

let db: ReturnType<typeof drizzle<typeof schema>>
vi.mock("../../db", async (orig) => ({ ...(await orig<object>()), getDatabase: () => db }))
vi.mock("../broadcast", () => ({ broadcastLifeChanged: () => {} }))

const { handleHabitsTool } = await import("../mcp-handlers")
const habitsLife = await import("../habits")

beforeEach(() => {
  db = drizzle(new Database(":memory:"), { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
})

const parse = (r: { content: { text: string }[] }) => JSON.parse(r.content[0]!.text)

describe("hub habits tool: undo", () => {
  it("removes that day's completion (also a value-0 log) and leaves other days", async () => {
    const habit = habitsLife.createHabit({ name: "Потренироваться", type: "good", frequency: "daily", goalDays: null, targetPerPeriod: 1 }) as { id: string }
    habitsLife.logCompletion(habit.id, "2026-10-23", 1)
    await handleHabitsTool({ action: "log_completion", habitId: habit.id, date: "2026-10-24", value: 0 })
    expect(db.select().from(habitLogs).all()).toHaveLength(2)

    expect(parse(await handleHabitsTool({ action: "undo", habitId: habit.id, date: "2026-10-24" }))).toEqual({ logged: false })
    expect(db.select().from(habitLogs).all().map((l) => l.date)).toEqual(["2026-10-23"])
    expect(parse(await handleHabitsTool({ action: "undo", habitId: habit.id, date: "2026-10-24" }))).toEqual({ logged: false })
  })
})
