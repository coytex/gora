import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import { beforeEach, describe, expect, it, vi } from "vitest"
import * as schema from "../../db/schema"

let db: ReturnType<typeof drizzle<typeof schema>>
vi.mock("../../db", async (orig) => ({ ...(await orig<object>()), getDatabase: () => db, isDatabaseOpen: () => true }))
vi.mock("../broadcast", () => ({ broadcastLifeChanged: () => {} }))

const { habitsRouter } = await import("../../trpc/routers/habits")
const caller = () => habitsRouter.createCaller({ getWindow: () => null, identity: { kind: "internal", source: "test" } } as never)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-24T12:00:00Z") })
  db = drizzle(new Database(":memory:"), { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
})

describe("habits management", () => {
  it("validates create/update with Russian errors", async () => {
    const api = caller()
    await expect(api.create({ name: "  " })).rejects.toThrow("Нужно название привычки")
    await expect(api.create({ name: "Бег", reminderTime: "25:00" })).rejects.toThrow("ЧЧ:ММ")
    await expect(api.create({ name: "Бег", schedule: [] })).rejects.toThrow("хотя бы один день")
    const h = await api.create({ name: " Бег ", color: "#22C55E", schedule: [5, 1, 1, 3], reminderTime: "07:30" })
    expect(h).toMatchObject({ name: "Бег", color: "#22c55e", schedule: "[1,3,5]", reminderTime: "07:30" })
    const edited = await api.update({ id: h.id, name: "Утренний бег", reminderTime: null, color: "#3b82f6" })
    expect(edited).toMatchObject({ name: "Утренний бег", reminderTime: null, color: "#3b82f6" })
    await expect(api.update({ id: "missing", name: "x" })).rejects.toThrow("Привычка не найдена")
    await expect(api.update({ id: h.id, schedule: [7] })).rejects.toThrow()
  })

  it("pause / archive / unarchive / reorder", async () => {
    const api = caller()
    const a = await api.create({ name: "A" })
    const b = await api.create({ name: "B" })
    const c = await api.create({ name: "C", type: "bad" })
    // newest on top by default
    expect((await api.list()).map((h) => h.name)).toEqual(["C", "B", "A"])

    await api.setPaused({ id: b.id, paused: true })
    expect((await api.list()).map((h) => h.name)).toEqual(["C", "A"])
    expect((await api.getGoodStatus({ days: 7 })).habits.map((h) => h.name)).toEqual(["A"])
    expect((await api.getGoodStatus({ days: 7, includeInactive: true })).habits.map((h) => h.name)).toEqual(["B", "A"])
    await api.setPaused({ id: b.id, paused: false })

    await api.archive({ id: c.id, archived: true })
    expect((await api.list({ activeOnly: false })).map((h) => h.name)).toEqual(["B", "A"])
    expect((await api.list({ activeOnly: false, includeArchived: true })).map((h) => h.name)).toEqual(["C", "B", "A"])
    expect(await api.getBadStats()).toEqual([])
    expect((await api.getBadStats({ includeInactive: true }))[0]?.archivedAt).toBeInstanceOf(Date)
    await expect(api.setPaused({ id: c.id, paused: false })).rejects.toThrow("Сначала верните привычку из архива")
    const back = await api.archive({ id: c.id, archived: false })
    expect(back).toMatchObject({ archivedAt: null, isActive: 1 })

    await api.reorder({ ids: [a.id, c.id] })
    expect((await api.list()).map((h) => h.name)).toEqual(["A", "C", "B"])
    await expect(api.reorder({ ids: ["nope"] })).rejects.toThrow("Привычка не найдена")
    await expect(api.archive({ id: "nope", archived: true })).rejects.toThrow("Привычка не найдена")
  })
})
