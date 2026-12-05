import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import { beforeEach, describe, expect, it, vi } from "vitest"
import * as schema from "../../db/schema"
import { calendarEvents, chats, contentSpaces, diaryEntries, financeAccounts, financeTransactions, goals, habitLogs, habits, people, projects, reminders, runs, subChats } from "../../db/schema"
import { greeting, moodLine, praiseLine, recapLine } from "../../../../shared/today-mood"

let sqlite: Database.Database
let db: ReturnType<typeof drizzle<typeof schema>>
vi.mock("../../db", async (orig) => ({ ...(await orig<object>()), getDatabase: () => db, getSqlite: () => sqlite, isDatabaseOpen: () => true }))
vi.mock("../broadcast", () => ({ broadcastLifeChanged: () => {} }))
const activeRuns = vi.hoisted(() => ({ list: [] as any[] }))
vi.mock("../../runs/registry", () => ({ getRunRegistry: () => ({ listActive: () => activeRuns.list }) }))

const { getTodayOverview, goalNextStep, lastMeaningfulLine, nextBirthday, pickTips, suggestable } = await import("../today-overview")

const TODAY = "2026-10-24" // Saturday
const day = { today: TODAY, startMs: Date.parse("2026-10-23T21:00:00Z"), endMs: Date.parse("2026-10-24T20:59:59Z") } // MSK day

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-24T16:00:00Z") })
  sqlite = new Database(":memory:")
  db = drizzle(sqlite, { schema })
  migrateDatabase(db, REPO_MIGRATIONS_DIR)
  activeRuns.list = []
})

describe("today overview", () => {
  it("ring, streaks with a week of dots, the milestone, people nudges and the recap come from real rows", async () => {
    db.insert(habits).values([
      { id: "run", name: "Пробежка", type: "good" },
      { id: "read", name: "Читать", type: "good" },
      { id: "weekday", name: "Планёрка", type: "good", schedule: "[1,2,3,4,5]" },
      { id: "bad", name: "Сахар", type: "bad" },
    ]).run()
    // Пробежка: 7 days in a row through today → milestone 7; Читать: not today.
    db.insert(habitLogs).values([
      ...["18", "19", "20", "21", "22", "23", "24"].map((d) => ({ habitId: "run", date: `2026-10-${d}` })),
      { habitId: "read", date: "2026-10-23" },
    ]).run()
    db.insert(reminders).values([
      { title: "Позвонить", dueAt: new Date("2026-10-24T10:00:00Z"), completedAt: new Date("2026-10-24T10:05:00Z"), status: "done" },
      { title: "Оплатить", dueAt: new Date("2026-10-24T18:00:00Z") },
      { title: "Завтра", dueAt: new Date("2026-10-25T10:00:00Z") },
    ]).run()
    db.insert(people).values([
      { id: "me", name: "Анна Петрова", relationship: "self" },
      { id: "ann", name: "Аня", relationship: "friend", profile: JSON.stringify({ birthday: "1994-10-27" }), nextFollowUpAt: new Date("2026-10-20T09:00:00Z") },
      { id: "far", name: "Далёкий", relationship: "work", profile: JSON.stringify({ birthday: "03-15" }) },
    ]).run()
    db.insert(goals).values({ id: "g", title: "Пробежать 100 км", currentValue: 40, targetValue: 100, unit: "км", deadline: new Date("2026-11-23T00:00:00Z") }).run()

    const o = await getTodayOverview(day)
    expect(o.ownerName).toBe("Анна")
    expect(o.isWeekend).toBe(true)
    // Планёрка is not scheduled on Saturday: 2 due habits, 1 done; reminders 1/2; no board tasks.
    expect(o.ring.habits).toEqual({ done: 1, total: 2 })
    expect(o.ring.reminders).toEqual({ done: 1, total: 2 })
    expect(o.ring).toMatchObject({ done: 2, total: 4, pct: 50 })
    expect(o.habits.map((h) => h.id)).toEqual(["read", "run", "weekday"])
    const run = o.habits.find((h) => h.id === "run")!
    expect(run).toMatchObject({ streak: 7, doneToday: true, dueToday: true })
    expect(run.week.map((d) => d.done)).toEqual([true, true, true, true, true, true, true])
    expect(o.habits.find((h) => h.id === "weekday")!.week.map((d) => d.scheduled)).toEqual([false, true, true, true, true, true, false])
    expect(o.milestone).toEqual({ habitId: "run", name: "Пробежка", streak: 7 })
    expect(o.people.followUps).toMatchObject([{ id: "ann", overdueDays: 4 }])
    expect(o.people.birthdays).toEqual([{ id: "ann", name: "Аня", date: "2026-10-27", inDays: 3, turns: 32, photoUrl: null }])
    expect(o.goals[0]).toMatchObject({ pct: 40, nextStep: "≈ 2 км в день", daysLeft: 30 })
    expect(o.recap).toEqual({ habitsDone: 1, tasksDone: 0, remindersDone: 1, diaryWritten: false })
    expect(o.weather).toBeNull()
    // Three different tips: a goal step, the birthday (beats the follow-up), a rule tip.
    expect(o.tips.map((t) => t.kind)).toEqual(["goal", "people", "habit"])
    expect(o.tips[1]!.body).toBe("Аня: день рождения через 3 дня, исполнится 32.")
    expect(o.tips[1]!.actions.map((a) => a.label)).toEqual(["Сделать", "Напомнить позже"])
  })

  it("with today's diary entry written, no tip asks to write one", async () => {
    db.insert(diaryEntries).values({ title: "День", content: "Пробежал 5 км", createdAt: new Date("2026-10-24T10:00:00Z") }).run()
    const o = await getTodayOverview(day)
    expect(o.recap.diaryWritten).toBe(true)
    expect(o.tips.some((t) => t.kind === "diary")).toBe(false)
    expect(o.lastDiary).toMatchObject({ title: "День", line: "Пробежал 5 км" })
  })

  it("a deleted diary entry or a page from another space does not count as «written today»", async () => {
    db.insert(contentSpaces).values({ id: "docs", name: "Docs" }).run()
    const createdAt = new Date("2026-10-24T10:00:00Z")
    db.insert(diaryEntries).values({ title: "Удалена", content: "x", createdAt, deletedAt: new Date("2026-10-24T11:00:00Z") }).run()
    db.insert(diaryEntries).values({ title: "Документ", content: "x", createdAt, spaceId: "docs" }).run()
    const o = await getTodayOverview(day)
    expect(o.recap.diaryWritten).toBe(false)

    db.insert(diaryEntries).values({ title: "День", content: "Пробежал 5 км", createdAt }).run()
    expect((await getTodayOverview(day)).recap.diaryWritten).toBe(true)
  })

  it("the last diary line drops markdown, links and rulers", () => {
    expect(lastMeaningfulLine("# Утро\n\nПробежал **5 км** по [парку](http://x)\n---\n")).toBe("Пробежал 5 км по парку")
    expect(lastMeaningfulLine("- [ ] купить хлеб")).toBe("купить хлеб")
    expect(lastMeaningfulLine("  \n")).toBeNull()
    expect(lastMeaningfulLine("Сделал бриф\n\n## Следующие шаги")).toBe("Сделал бриф")
  })

  it("fills the page: week ahead, month money, people to contact, finished agents, a 35-day habit strip", async () => {
    db.insert(habits).values({ id: "run", name: "Пробежка", type: "good" }).run()
    db.insert(habitLogs).values([{ habitId: "run", date: "2026-10-24" }, { habitId: "run", date: "2026-09-20" }]).run()
    db.insert(reminders).values({ title: "Стоматолог", dueAt: new Date("2026-10-27T09:00:00Z") }).run()
    db.insert(calendarEvents).values({ title: "Концерт", startAt: new Date("2026-10-29T16:00:00Z") }).run()
    db.insert(calendarEvents).values({ title: "Далеко", startAt: new Date("2026-11-20T16:00:00Z") }).run()
    db.insert(financeAccounts).values({ id: "acc", name: "Карта", currency: "RUB", balance: 0 }).run()
    db.insert(financeTransactions).values([
      { accountId: "acc", type: "expense", amount: 150000, date: new Date("2026-10-05T10:00:00Z") },
      { accountId: "acc", type: "expense", amount: 99900, date: new Date("2026-09-30T10:00:00Z") },
      { accountId: "acc", type: "income", amount: 500000, date: new Date("2026-10-10T10:00:00Z") },
    ]).run()
    db.insert(people).values([
      { id: "old", name: "Давний друг", relationship: "friend", importance: 2, lastContactAt: new Date("2026-08-01T10:00:00Z") },
      { id: "fresh", name: "Недавний", relationship: "friend", lastContactAt: new Date("2026-10-20T10:00:00Z") },
    ]).run()
    db.insert(projects).values({ id: "p", name: "Gora", path: "/tmp/gora" }).run()
    db.insert(chats).values({ id: "c", name: "Чат", projectId: "p" }).run()
    db.insert(subChats).values({ id: "s", name: "Починить сборку", chatId: "c" }).run()
    const t = Date.parse("2026-10-24T12:00:00Z")
    db.insert(runs).values({ id: "r", clientMessageId: "m", requestHash: "h", subChatId: "s", chatId: "c", target: "server", provider: "claude", status: "completed", ownerEpoch: 1, inputJson: "{}", acceptedAt: t, finishedAt: t + 60_000, createdAt: t, updatedAt: t }).run()

    const o = await getTodayOverview(day)
    expect(o.weekAhead.map((w) => [w.kind, w.title])).toEqual([["reminder", "Стоматолог"], ["event", "Концерт"]])
    expect(o.money).toEqual({ month: [{ currency: "RUB", spent: 150000, income: 500000 }], balances: [], nextPayment: null })
    expect(o.peopleSuggested).toEqual([{ id: "old", name: "Давний друг", relationship: "friend", photoUrl: null, reason: "silence", days: 84 }])
    expect(o.agentsDone).toMatchObject([{ title: "Починить сборку", project: "Gora", status: "completed" }])
    const strip = o.habits[0]!.month
    expect(strip).toHaveLength(35)
    expect(strip.at(-1)).toBe(true)
    expect(strip.filter(Boolean)).toHaveLength(2)
  })

  it("a conversation with a system agent is listed under the agent's name, running or finished, never under the hidden project", async () => {
    const { createAgent } = await import("../../gora-agents/store")
    const agent = createAgent({ name: "Аналитик", description: "", skills: [], tools: {}, systemPrompt: "p", icon: "Bot" })
    db.insert(projects).values({ id: "ap", name: "Агенты", path: "/tmp/agents-home" }).run()
    db.insert(chats).values({ id: "ac", name: "Разговор", projectId: "ap", kind: "agent", agentId: agent.id }).run()
    db.insert(subChats).values({ id: "as", name: "Разбор логов", chatId: "ac" }).run()
    db.insert(projects).values({ id: "p", name: "Gora", path: "/tmp/gora" }).run()
    db.insert(chats).values({ id: "c", name: "Чат", projectId: "p" }).run()
    db.insert(subChats).values({ id: "s", name: "Починить сборку", chatId: "c" }).run()
    const t = Date.parse("2026-10-24T12:00:00Z")
    const run = (id: string, sub: string, chat: string, patch: object) => db.insert(runs).values({ id, clientMessageId: id, requestHash: "h", subChatId: sub, chatId: chat, target: "server", provider: "claude-code", status: "completed", ownerEpoch: 1, inputJson: "{}", acceptedAt: t, finishedAt: t + 60_000, createdAt: t, updatedAt: t, ...patch } as any).run()
    run("done-agent", "as", "ac", {})
    run("done-plain", "s", "c", { finishedAt: t + 30_000 })
    activeRuns.list = [{ id: "live-agent", subChatId: "as", chatId: "ac", provider: "claude-code", acceptedAt: t, startedAt: t }, { id: "live-plain", subChatId: "s", chatId: "c", provider: "codex", acceptedAt: t, startedAt: t }]

    const o = await getTodayOverview(day)
    expect(o.agentsDone.find((item) => item.runId === "done-agent")).toMatchObject({ title: "Разбор логов", project: null, agent: { id: agent.id, name: "Аналитик", icon: "Bot" } })
    expect(o.agentsDone.find((item) => item.runId === "done-plain")).toMatchObject({ project: "Gora", agent: null })
    expect(o.agents.find((item) => item.runId === "live-agent")).toMatchObject({ agent: { name: "Аналитик" } })
    expect(o.agents.find((item) => item.runId === "live-plain")).toMatchObject({ agent: null })
  })

  it("never suggests exes, partners, hidden or «не общаться» people; silence only for family/friends/work; hub runs are not agents", async () => {
    const long = new Date("2026-07-01T10:00:00Z")
    db.insert(people).values([
      { id: "ex", name: "Вика", relationship: "ex", lastContactAt: long, nextFollowUpAt: new Date("2026-10-20T09:00:00Z") },
      { id: "partner", name: "Партнёр", relationship: "romantic", lastContactAt: long },
      { id: "hidden", name: "Скрытый", relationship: "friend", lastContactAt: long, profile: JSON.stringify({ hideFromHome: true }) },
      { id: "tagged", name: "Блок", relationship: "friend", lastContactAt: long, tags: JSON.stringify(["не общаться"]) },
      { id: "other", name: "Знакомый", relationship: "other", lastContactAt: long },
      { id: "mom", name: "Мама", relationship: "family", lastContactAt: new Date("2026-09-01T10:00:00Z") },
      { id: "friend", name: "Друг", relationship: "friend", lastContactAt: long },
      { id: "bdex", name: "Бывшая", relationship: "ex", profile: JSON.stringify({ birthday: "1990-10-25" }) },
    ]).run()
    db.insert(projects).values({ id: "hp", name: "Home", path: "/tmp/home" }).run()
    db.insert(chats).values({ id: "hub", name: "Home", projectId: "hp", kind: "hub" }).run()
    db.insert(subChats).values({ id: "hs", name: "привет", chatId: "hub" }).run()
    const t = Date.parse("2026-10-24T12:00:00Z")
    db.insert(runs).values({ id: "hr", clientMessageId: "m", requestHash: "h", subChatId: "hs", chatId: "hub", target: "server", provider: "claude", status: "completed", ownerEpoch: 1, inputJson: "{}", acceptedAt: t, finishedAt: t + 1000, createdAt: t, updatedAt: t }).run()
    db.insert(financeAccounts).values({ id: "acc", name: "Карта", currency: "RUB", balance: 13400000 }).run()

    const o = await getTodayOverview(day)
    expect(o.peopleSuggested.map((p) => p.id)).toEqual(["mom", "friend"])
    expect(o.people.followUps).toEqual([])
    expect(o.people.birthdays).toEqual([])
    expect(o.agentsDone).toEqual([])
    expect(o.money).toEqual({ month: [], balances: [{ currency: "RUB", balance: 13400000 }], nextPayment: null })
    expect(suggestable({ relationship: "friend", tags: ["Умерла в 2020"], hideFromHome: false })).toBe(false)
    expect(suggestable({ relationship: "work", tags: ["бывший коллега"] })).toBe(true)
    expect(suggestable({ relationship: "friend", tags: ["умер"] })).toBe(false)
  })

  it("an AI tip that repeats a rule tip is dropped, so no sentence shows twice", () => {
    const rule = { id: "habit-due", kind: "habit" as const, title: "Привычки на сегодня", body: "Осталось закрыть: Читать. Один тик сейчас лучше идеального плана вечером.", section: "habits" as const }
    const copied = { id: "ai-2026-10-24", kind: "ai" as const, title: "Совет на день", body: rule.body }
    const tips = pickTips({ aiTip: copied, ruleTips: [rule], goals: [], people: { followUps: [], birthdays: [] } })
    expect(tips.map((t) => t.id)).toEqual(["habit-due"])
    const fresh = { ...copied, body: "Пробежка идёт 7 дней — сегодня добавь растяжку.", section: "habits" as const }
    const both = pickTips({ aiTip: fresh, ruleTips: [rule], goals: [], people: { followUps: [], birthdays: [] } })
    expect(both.map((t) => t.kind)).toEqual(["ai", "habit"])
    const legacy = { ...copied, body: "Осталось закрыть: Читать. Один тик сейчас лучше идеального плана вечером." }
    expect(pickTips({ aiTip: legacy, ruleTips: [], goals: [], people: { followUps: [], birthdays: [] } })).toEqual([])
    expect(both[0]!.actions.map((a) => a.label)).toEqual(["Сделать", "Напомнить позже"])
  })

  it("goal next step: a checklist line wins, then the pace, then the remainder", () => {
    const now = Date.parse("2026-10-24T12:00:00Z")
    expect(goalNextStep({ description: "- [x] купить кроссовки\n- [ ] записаться на забег", currentValue: 0, targetValue: 10, unit: "км", deadline: null }, now)).toBe("записаться на забег")
    expect(goalNextStep({ description: null, currentValue: 2, targetValue: 10, unit: "книг", deadline: null }, now)).toBeNull()
    expect(goalNextStep({ description: null, currentValue: 0, targetValue: 3, unit: "", deadline: new Date(now + 10 * 86_400_000) }, now)).toBe("≈ 0,3 в день")
    expect(goalNextStep({ description: null, currentValue: 5, targetValue: 5, unit: null, deadline: null }, now)).toBeNull()
  })

  it("birthdays: ISO, MM-DD and DD.MM forms; past dates roll to next year", () => {
    expect(nextBirthday("1990-10-24", TODAY)).toEqual({ date: "2026-10-24", inDays: 0, turns: 36 })
    expect(nextBirthday("10-23", TODAY)).toMatchObject({ date: "2027-10-23", inDays: 364, turns: null })
    expect(nextBirthday("1.11", TODAY)).toMatchObject({ date: "2026-11-01", inDays: 8 })
    expect(nextBirthday("весной", TODAY)).toBeNull()
  })
})

describe("today copy", () => {
  const base = { hour: 9, isWeekend: false, ring: { done: 0, total: 0, habits: { done: 0, total: 0 } }, eventsLeft: 0, followUps: 0, birthdayToday: null, topGoal: null, milestone: null }
  it("greets by time of day and speaks about the most meaningful fact", () => {
    expect(greeting(8, "Анна")).toBe("Доброе утро, Анна")
    expect(greeting(20, null)).toBe("Добрый вечер")
    // Progress counts are shown as numbers elsewhere; the line never repeats them.
    expect(moodLine({ ...base, ring: { done: 3, total: 5, habits: { done: 1, total: 3 } } })).toBeNull()
    expect(moodLine({ ...base, eventsLeft: 2, nextEventTime: "14:00" })).toBe("Сегодня ещё 2 события, ближайшее в 14:00")
    expect(moodLine({ ...base, followUps: 2, followUpName: "Аня" })).toBe("Ждут ответа: Аня и ещё 1")
    expect(moodLine({ ...base, birthdayToday: "Аня" })).toBe("Сегодня день рождения: Аня")
    // Nothing worth saying → no line at all, never a slogan.
    expect(moodLine({ ...base, hour: 19, topGoal: "Марафон" })).toBeNull()
    expect(moodLine(base)).toBeNull()
  })
  it("recap lists only what was done; praise is stable per day", () => {
    expect(recapLine({ habitsDone: 3, tasksDone: 2, remindersDone: 0, diaryWritten: true })).toBe("Сегодня ты: ✓ 3 привычки, ✓ 2 задачи, ✓ запись в дневнике")
    expect(recapLine({ habitsDone: 0, tasksDone: 0, remindersDone: 0, diaryWritten: false })).toBeNull()
    expect(praiseLine(TODAY)).toBe(praiseLine(TODAY))
  })
})
