import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import { beforeEach, describe, expect, it, vi } from "vitest"
import * as schema from "../../db/schema"
import { boardMembers, boardTasks, boardColumns, boards, habitLogs, habits } from "../../db/schema"

let db: ReturnType<typeof drizzle<typeof schema>>
vi.mock("../../db", async (orig) => ({ ...(await orig<object>()), getDatabase: () => db, isDatabaseOpen: () => true }))

const goals = await import("../goals")
const { createCaller } = await import("../../trpc/routers/goals").then((m) => ({ createCaller: m.goalsRouter.createCaller }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-24T12:00:00Z") })
  db = drizzle(new Database(":memory:"), { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
})

describe("goals v2", () => {
  it("steps mode: milestones + linked board tasks drive progress, the next step and the completion signal", () => {
    db.insert(boards).values({ id: "b", title: "Доска" }).run()
    db.insert(boardColumns).values({ id: "c", boardId: "b", title: "Todo" }).run()
    db.insert(boardTasks).values({ id: "t", boardId: "b", columnId: "c", title: "Купить кроссовки", completed: 1 }).run()
    const { goal } = goals.createGoal({ title: "Марафон", emoji: "🏃", milestones: ["Пробежать 10 км", "Пробежать 21 км"] })
    expect(goal).toMatchObject({ progressMode: "steps", progress: 0, nextStep: "Пробежать 10 км", steps: { done: 0, total: 2 }, emoji: "🏃" })

    goals.linkGoal(goal.id, "board_task", "t")
    goals.linkGoal(goal.id, "board_task", "t") // idempotent
    const detail = goals.getGoal(goal.id)
    expect(detail.links).toMatchObject([{ kind: "board_task", title: "Купить кроссовки", status: "done", missing: false }])
    expect(detail.steps).toEqual({ done: 1, total: 3 })
    expect(detail.progress).toBe(33)

    const [first, second] = detail.milestones
    expect(goals.updateMilestone(first!.id, { done: true }).completedNow).toBe(false)
    const done = goals.updateMilestone(second!.id, { done: true })
    expect(done).toMatchObject({ completedNow: true, goal: { progress: 100, nextStep: null } })
    expect(goals.getGoal(goal.id).events.map((e) => e.kind)).toEqual(expect.arrayContaining(["created", "milestone"]))
  })

  it("value and manual modes; status done sets completedAt and celebrates once", () => {
    const { goal } = goals.createGoal({ title: "Книги", targetValue: 12, currentValue: 3, unit: "книг", deadline: Date.parse("2026-12-31T00:00:00Z") })
    expect(goal).toMatchObject({ progressMode: "value", progress: 25, daysLeft: 68, nextStep: "≈ 0,2 книг в день" })
    expect(goals.updateGoal(goal.id, { progressMode: "manual", manualProgress: 140 }).goal.progress).toBe(100)
    const paused = goals.updateGoal(goal.id, { progressMode: "value", status: "paused" })
    expect(paused.goal.status).toBe("paused")
    const finished = goals.updateGoal(goal.id, { status: "done" })
    expect(finished.completedNow).toBe(true)
    expect(finished.goal.completedAt).toBeInstanceOf(Date)
    expect(goals.updateGoal(goal.id, { title: "Книги 2026" }).completedNow).toBe(false)
    expect(goals.getGoal(goal.id).events.filter((e) => e.kind === "status").map((e) => e.body)).toEqual(["done", "paused"])
  })

  it("soft delete hides a goal everywhere until restored; reorder sets the owner's order", () => {
    const a = goals.createGoal({ title: "A" }).goal
    const b = goals.createGoal({ title: "B" }).goal
    goals.reorderGoals([b.id, a.id])
    expect(goals.listGoals().map((g) => g.title)).toEqual(["B", "A"])
    goals.deleteGoal(a.id)
    expect(goals.listGoals().map((g) => g.title)).toEqual(["B"])
    expect(() => goals.getGoal(a.id)).toThrow("Цель не найдена")
    goals.restoreGoal(a.id)
    expect(goals.listGoals().map((g) => g.title)).toEqual(["B", "A"])
  })

  it("linked habits resolve with their streak; notes are kept in history", () => {
    db.insert(habits).values({ id: "h", name: "Бег", type: "good" }).run()
    db.insert(habitLogs).values([{ habitId: "h", date: "2026-10-23" }, { habitId: "h", date: "2026-10-24" }]).run()
    const { goal } = goals.createGoal({ title: "Форма" })
    goals.linkGoal(goal.id, "habit", "h")
    goals.addGoalNote(goal.id, "  Начал с 3 км  ")
    const detail = goals.getGoal(goal.id)
    expect(detail.links).toMatchObject([{ kind: "habit", title: "Бег", streak: 2, doneToday: true }])
    expect(detail.events[0]).toMatchObject({ kind: "note", body: "Начал с 3 км" })
    goals.unlinkGoal(detail.links[0]!.id)
    expect(goals.getGoal(goal.id).linkCounts.habit).toBe(0)
  })

  it("router: validation, errors map to tRPC codes, create/update return { goal, completedNow }", async () => {
    const caller = createCaller({ getWindow: () => null, identity: { kind: "internal", source: "test" } } as never)
    const created = await caller.create({ title: "Испанский", milestones: ["A1"] })
    expect(created.goal.title).toBe("Испанский")
    const updated = await caller.update({ id: created.goal.id, status: "done" })
    expect(updated.completedNow).toBe(true)
    await expect(caller.get({ id: "nope" })).rejects.toMatchObject({ code: "NOT_FOUND" })
    await expect(caller.update({ id: created.goal.id, title: "   " })).rejects.toMatchObject({ code: "BAD_REQUEST" })
    expect((await caller.list({ status: "done" })).map((g) => g.id)).toEqual([created.goal.id])
  })
})

// Keep board fixtures honest: a "me" member is not needed for goal links.
void boardMembers
