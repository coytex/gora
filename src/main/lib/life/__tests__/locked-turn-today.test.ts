import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import { resolve } from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"
import * as schema from "../../db/schema"
import { calendarEvents, habitLogs } from "../../db/schema"

let db: ReturnType<typeof drizzle<typeof schema>>
vi.mock("../../db", async (orig) => ({ ...(await orig<object>()), getDatabase: () => db, isDatabaseOpen: () => true }))
vi.mock("../broadcast", () => ({ broadcastLifeChanged: () => {} }))

const { lockedHubTools } = await import("../locked-turn")
const habitsLife = await import("../habits")
const { createDeviceRequestBroker } = await import("../../device/device-requests")

const locked = { timeZone: "Europe/Moscow", platform: "android", locked: true } as const
const parse = (r: { content: { text: string }[] }) => JSON.parse(r.content[0]!.text)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-24T09:00:00Z") })
  db = drizzle(new Database(":memory:"), { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
})

describe("locked turn: today and habits", () => {
  it("today: titles and times of today's events and reminders only", async () => {
    db.insert(calendarEvents).values([
      { title: "Стоматолог", description: "секрет", startAt: new Date("2026-10-24T12:00:00Z"), endAt: new Date("2026-10-24T13:00:00Z") },
      { title: "Завтра", startAt: new Date("2026-10-25T12:00:00Z") },
    ]).run()
    const list = vi.fn(() => [{ id: "r", title: "Позвонить", dueAt: new Date("2026-10-24T15:00:00Z"), rrule: null, status: "open", snoozedUntil: null, timeZone: null }])
    const tools = lockedHubTools({ sourceChatId: "hub", deviceContext: locked }, { reminders: () => ({ list }) as never })
    const out = parse(await tools.today.handler())
    expect(out).toMatchObject({ date: "2026-10-24", timeZone: "Europe/Moscow" })
    expect(out.events).toEqual([{ title: "Стоматолог", start: "2026-10-24T12:00:00.000Z", end: "2026-10-24T13:00:00.000Z", allDay: false }])
    expect(out.reminders).toEqual([{ title: "Позвонить", at: "2026-10-24T15:00:00.000Z", done: false }])
    expect(JSON.stringify(out)).not.toContain("секрет")
  })

  it("habits: due names, log by name (today in the device zone), ambiguity returns candidates", async () => {
    const a = habitsLife.createHabit({ name: "Потренироваться", type: "good", frequency: "daily", goalDays: null, targetPerPeriod: 1 }) as { id: string }
    habitsLife.createHabit({ name: "Читать", type: "good", frequency: "daily", goalDays: null, targetPerPeriod: 1 })
    habitsLife.createHabit({ name: "Читать вслух", type: "good", frequency: "daily", goalDays: null, targetPerPeriod: 1 })
    const tools = lockedHubTools({ sourceChatId: "hub", deviceContext: locked })
    expect(parse(await tools.habits.handler({ action: "log", habitName: "тренир" }))).toMatchObject({ status: "logged", habit: "Потренироваться", date: "2026-10-24" })
    expect(db.select().from(habitLogs).all()).toMatchObject([{ habitId: a.id, date: "2026-10-24", value: 1 }])
    expect(parse(await tools.habits.handler({ action: "log", habitName: "Читать" }))).toMatchObject({ status: "logged", habit: "Читать" })
    expect(parse(await tools.habits.handler({ action: "log", habitName: "чит" }))).toMatchObject({ status: "ambiguous" })
    expect(parse(await tools.habits.handler({ action: "delete", habitId: a.id })).needsUnlock).toBe(true)
    // Phone QA: «отметь тренировку» → «Потренироваться».
    db.delete(habitLogs).run()
    expect(parse(await tools.habits.handler({ action: "log", habitName: "тренировку" }))).toMatchObject({ status: "logged", habit: "Потренироваться" })
    const missing = parse(await tools.habits.handler({ action: "log", habitName: "медитация" }))
    expect(missing.status).toBe("not_found")
    expect(missing.candidates.map((c: { name: string }) => c.name).sort()).toEqual(["Потренироваться", "Читать", "Читать вслух"])
  })

  it("the phone calendar result is cut to today and cut to titles and times", async () => {
    const broker = createDeviceRequestBroker()
    const tools = lockedHubTools({ sourceChatId: "hub", deviceContext: locked, runId: "r1", broker })
    const pending = tools.device_action.handler({ action: "calendar.device.list", params: { from: "2026-01-01T00:00:00Z", until: "2027-01-01T00:00:00Z" } }, { toolCallId: "c1" })
    await Promise.resolve()
    await new Promise((r) => setImmediate(r))
    broker.report({ runId: "r1", toolCallId: "c1", action: "calendar.device.list", ok: true, result: { events: [
      { id: "1", title: "Врач", start: "2026-10-24T10:00:00Z", end: "2026-10-24T11:00:00Z", allDay: false, location: "дом", calendar: "work" },
      { id: "2", title: "Отпуск", start: "2026-12-01T00:00:00Z", end: "2026-12-10T00:00:00Z", allDay: true },
    ] } })
    const out = parse(await pending)
    expect(out.result.events).toEqual([{ title: "Врач", start: "2026-10-24T10:00:00Z", end: "2026-10-24T11:00:00Z", allDay: false }])
  })
})
