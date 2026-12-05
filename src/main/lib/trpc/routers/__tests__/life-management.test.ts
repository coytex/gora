import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../../db/migrate"
import { beforeEach, describe, expect, it, vi } from "vitest"
import * as schema from "../../../db/schema"
import { people } from "../../../db/schema"

let db: ReturnType<typeof drizzle<typeof schema>>
vi.mock("../../../db", async (orig) => ({ ...(await orig<object>()), getDatabase: () => db, isDatabaseOpen: () => true }))

const ctx = { getWindow: () => null, identity: { kind: "internal", source: "test" } } as never
const { createCalendarRouter } = await import("../calendar")
const { peopleRouter } = await import("../people")
const { memoryRouter } = await import("../memory")

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-24T12:00:00Z") })
  db = drizzle(new Database(":memory:"), { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
})

describe("calendar event validation", () => {
  it("rejects empty titles, bad colors and end before start (Russian messages)", async () => {
    const api = createCalendarRouter({ getDatabase: () => db as never }).createCaller(ctx)
    await expect(api.eventsCreate({ title: "  ", startAt: 1000 })).rejects.toThrow("Нужно название события")
    await expect(api.eventsCreate({ title: "Врач", startAt: 1000, color: "red" })).rejects.toThrow("#rrggbb")
    await expect(api.eventsCreate({ title: "Врач", startAt: 2000, endAt: 1000 })).rejects.toThrow("Окончание события раньше начала")
    const e = await api.eventsCreate({ title: " Врач ", startAt: 1000, endAt: 2000, color: "#3b82f6", alertMinutes: 15 })
    expect(e).toMatchObject({ title: "Врач", alertMinutes: 15 })
    await expect(api.eventsUpdate({ id: e.id, startAt: 5000 })).rejects.toThrow("Окончание события раньше начала")
    const moved = await api.eventsUpdate({ id: e.id, startAt: 5000, endAt: null, alertMinutes: null })
    expect(moved).toMatchObject({ endAt: null, alertMinutes: null })
    await expect(api.eventsUpdate({ id: "missing", title: "x" })).rejects.toThrow("Событие не найдено")
  })
})

describe("people.interactionUpdate", () => {
  it("edits kind, text and date of a logged interaction", async () => {
    db.insert(people).values({ id: "p", name: "Саша" }).run()
    const api = peopleRouter.createCaller(ctx)
    const item = await api.interactionAdd({ personId: "p", type: "note", summary: "Созвонились", happenedAt: 1000 })
    const edited = await api.interactionUpdate({ id: item.id, type: "call", summary: " Долгий звонок ", happenedAt: 5000 })
    expect(edited).toMatchObject({ type: "call", summary: "Долгий звонок" })
    expect(edited.happenedAt.getTime()).toBe(5000)
    await expect(api.interactionUpdate({ id: item.id, summary: "  " })).rejects.toThrow("Нужен текст записи")
    await expect(api.interactionUpdate({ id: "missing", summary: "x" })).rejects.toThrow("Запись не найдена")
  })
})

describe("memory.upsert validation", () => {
  it("requires a title and updates an existing node in place", async () => {
    const api = memoryRouter.createCaller(ctx)
    await expect(api.upsert({ title: "   " })).rejects.toThrow("Нужно название узла")
    const node = await api.upsert({ title: "Кофе", kind: "fact", content: "Пьёт без сахара", importance: 3 })
    const edited = await api.upsert({ id: node.id, title: "Кофе по утрам", importance: 4, tags: ["привычки"] })
    expect(edited).toMatchObject({ id: node.id, title: "Кофе по утрам", importance: 4, content: "Пьёт без сахара" })
  })
})
