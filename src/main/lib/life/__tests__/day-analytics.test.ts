import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import * as schema from "../../db/schema"
import { diaryEntries, habitLogs, habits, people, personInteractions } from "../../db/schema"

let db: ReturnType<typeof drizzle<typeof schema>>
let sqlite: Database.Database
vi.mock("../../db", async (orig) => ({ ...(await orig<object>()), getDatabase: () => db, getSqlite: () => sqlite, isDatabaseOpen: () => true }))
vi.mock("../turn-context", () => ({ ownerTimeZone: () => "Europe/Moscow" }))

const analytics = await import("../day-analytics")
const { setOneShotLlmForTests, LlmUnavailableError } = await import("../hub-llm")
const { purgeStaleAdviceCache } = await import("../advice")

// 2026-10-24 in Moscow = 2026-10-23T21:00Z … 2026-10-24T20:59:59.999Z
const DAY = "2026-10-24"
const at = (iso: string) => new Date(iso)

const ANSWER = JSON.stringify({ mood: 7, energy: 6.5, stress: 3, focus: 8, summary: "QA: спокойный день, пробежка сделана.", recommendations: ["QA: повтори пробежку утром", "QA: третье", "QA: лишнее"] })

function seedDay() {
  db.insert(diaryEntries).values({ title: "QA запись", content: "QA: пробежал 5 км, настроение отличное", mood: 4, moodEnergy: 4, createdAt: at("2026-10-24T08:00:00Z") }).run()
  // 23:30 Moscow the day before — not this day.
  db.insert(diaryEntries).values({ title: "QA вчера", content: "QA: не этот день", createdAt: at("2026-10-23T20:30:00Z") }).run()
  db.insert(habits).values([
    { id: "h1", name: "QA бег", type: "good", schedule: "[0,1,2,3,4,5,6]", createdAt: at("2026-10-01T00:00:00Z") },
    { id: "h2", name: "QA чтение", type: "good", schedule: "[0,1,2,3,4,5,6]", createdAt: at("2026-10-01T00:00:00Z") },
    // Created after the day: not part of it.
    { id: "h3", name: "QA новая", type: "good", schedule: "[0,1,2,3,4,5,6]", createdAt: at("2026-10-25T08:00:00Z") },
  ]).run()
  db.insert(habitLogs).values({ habitId: "h1", date: DAY }).run()
  db.insert(people).values([
    { id: "p1", name: "QA Друг", relationship: "friend" },
    { id: "p2", name: "QA Бывшая", relationship: "ex" },
    { id: "p3", name: "QA Не общаться", relationship: "friend", tags: JSON.stringify(["не общаться"]) },
  ]).run()
  db.insert(personInteractions).values([
    { personId: "p1", type: "call", summary: "QA созвон", happenedAt: at("2026-10-24T10:00:00Z") },
    { personId: "p2", type: "message", summary: "QA секрет", happenedAt: at("2026-10-24T11:00:00Z") },
    { personId: "p3", type: "message", summary: "QA секрет 2", happenedAt: at("2026-10-24T12:00:00Z") },
  ]).run()
}

beforeEach(() => {
  sqlite = new Database(":memory:")
  db = drizzle(sqlite, { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
})
afterEach(() => setOneShotLlmForTests(null))

describe("day analytics", () => {
  it("day bounds and dates follow the owner's zone", () => {
    expect(analytics.dayBounds(DAY, "Europe/Moscow")).toEqual({ startMs: Date.parse("2026-10-23T21:00:00Z"), endMs: Date.parse("2026-10-24T20:59:59.999Z") })
    expect(analytics.ymdInZone(Date.parse("2026-10-24T21:30:00Z"), "Europe/Moscow")).toBe("2026-10-25")
  })

  it("collects the day's facts and never passes excluded people to the model", () => {
    seedDay()
    const facts = analytics.collectDayFacts(DAY)
    expect(facts.diary.map((d) => d.title)).toEqual(["QA запись"])
    expect(facts.habits).toMatchObject({ scheduled: 2, done: 1, doneNames: ["QA бег"], missedNames: ["QA чтение"] })
    expect(facts.people).toEqual([{ name: "QA Друг", type: "call", summary: "QA созвон" }])
    expect(JSON.stringify(facts)).not.toContain("секрет")
  })

  it("an empty day does not call the model", async () => {
    const llm = vi.fn(async () => ANSWER)
    setOneShotLlmForTests(llm)
    expect(await analytics.generateDayAnalytics(DAY, { now: Date.parse("2026-10-25T09:00:00Z") })).toEqual({ date: DAY, status: "empty" })
    expect(llm).not.toHaveBeenCalled()
    expect(analytics.getDayAnalytics(DAY).status).toBe("empty")
  })

  it("asks oneShotLlm to check the format, so a prose answer from another provider can be retried on Claude", async () => {
    seedDay()
    let validate: ((text: string) => void) | undefined
    setOneShotLlmForTests(async (input) => { validate = input.validate; return ANSWER })
    expect((await analytics.generateDayAnalytics(DAY, { now: Date.parse("2026-10-25T09:00:00Z"), force: true })).status).toBe("ready")
    expect(validate).toBeTypeOf("function")
    expect(() => validate!("Сегодня был хороший день.")).toThrow("модель ответила не в том формате")
    expect(() => validate!(ANSWER)).not.toThrow()
  })

  it("a model failure is an error state and is not stored; success is stored and read back", async () => {
    seedDay()
    const now = Date.parse("2026-10-25T09:00:00Z")
    setOneShotLlmForTests(async () => { throw new LlmUnavailableError("нет активного аккаунта Claude") })
    expect(await analytics.generateDayAnalytics(DAY, { now })).toEqual({ date: DAY, status: "error", error: "Аналитика недоступна: нет активного аккаунта Claude" })
    expect(analytics.getDayAnalytics(DAY).status).toBe("missing")

    const llm = vi.fn(async () => `Вот: ${ANSWER}`)
    setOneShotLlmForTests(llm)
    const ready = await analytics.generateDayAnalytics(DAY, { now })
    expect(ready.status).toBe("ready")
    if (ready.status !== "ready") return
    expect(ready.analytics).toMatchObject({
      indices: { mood: 7, energy: 6.5, stress: 3, focus: 8 },
      discipline: 50,
      recommendations: ["QA: повтори пробежку утром", "QA: третье"],
      counts: { diary: 1, habitsDone: 1, habitsScheduled: 2, people: 1 },
    })
    expect(String((llm.mock.calls[0] as unknown[])[0] && JSON.stringify(llm.mock.calls[0]))).toContain("QA бег")
    expect(analytics.getDayAnalytics(DAY)).toMatchObject({ status: "ready", analytics: { summary: "QA: спокойный день, пробежка сделана." } })
    // Cached: no second call unless forced.
    await analytics.generateDayAnalytics(DAY, { now })
    expect(llm).toHaveBeenCalledTimes(1)
    await analytics.generateDayAnalytics(DAY, { now, force: true })
    expect(llm).toHaveBeenCalledTimes(2)
    expect(analytics.listAnalyticsDates()).toEqual([DAY])
  })

  it("refuses a future day and garbage answers", async () => {
    seedDay()
    expect(await analytics.generateDayAnalytics(DAY, { now: Date.parse("2026-10-23T12:00:00Z") })).toMatchObject({ status: "error", error: "Этот день ещё не наступил" })
    expect(() => analytics.parseModelAnswer("не JSON")).toThrow("не в том формате")
    expect(() => analytics.parseModelAnswer(`{"mood":5}`)).toThrow("не дала вывода")
  })

  it("nightly: generates yesterday only after 00:30 in the owner's zone", async () => {
    seedDay()
    const llm = vi.fn(async () => ANSWER)
    setOneShotLlmForTests(llm)
    expect(await analytics.nightlyTick(Date.parse("2026-10-24T21:10:00Z"))).toBeNull() // 00:10 Moscow
    const result = await analytics.nightlyTick(Date.parse("2026-10-24T21:40:00Z")) // 00:40 Moscow
    expect(result).toMatchObject({ date: DAY, status: "ready" })
    expect(await analytics.nightlyTick(Date.parse("2026-10-24T22:40:00Z"))).toBeNull()
    expect(llm).toHaveBeenCalledTimes(1)
  })

  it("purges cached canned 'AI' tips but keeps real ones", () => {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS hub_runtime (key TEXT PRIMARY KEY NOT NULL, value TEXT)`)
    const put = sqlite.prepare(`INSERT INTO hub_runtime (key, value) VALUES (?, ?)`)
    put.run("advice_ai_tip:2026-10-01", JSON.stringify({ body: "Осталось закрыть: QA. Один тик сейчас лучше идеального плана вечером." }))
    put.run("advice_ai_tip:2026-10-02", JSON.stringify({ body: "(local) QA" }))
    put.run("advice_ai_tip:2026-10-03", JSON.stringify({ body: "QA: позвони Ане до обеда — она ждёт ответа с понедельника." }))
    put.run("owner_last_location", "{}")
    expect(purgeStaleAdviceCache()).toBe(2)
    expect((sqlite.prepare(`SELECT key FROM hub_runtime WHERE key LIKE 'advice%' OR key LIKE 'owner%' ORDER BY key`).all() as Array<{ key: string }>).map((r) => r.key))
      .toEqual(["advice_ai_tip:2026-10-03", "owner_last_location"])
  })
})
