/**
 * Daily AI analytics («Аналитика дня»): for one day in the
 * owner's zone, collect the facts — diary entries with self-reported mood,
 * habits done vs scheduled, goal events, finished tasks and agents, people
 * interactions (never the excluded ones), money — and ask the hub's model for
 * mood / energy / stress / focus indices, a short Russian summary and 1–2
 * concrete recommendations.
 *
 * Stored per date in `hub_runtime` (`day_analytics:YYYY-MM-DD`). Failures are
 * returned as an error state and never cached. A nightly runner generates the
 * previous day once it is over in the owner's zone.
 */
import { tm } from "../i18n"
import { and, desc, eq, gte, inArray, isNull, lte } from "drizzle-orm"
import { getDatabase, getSqlite } from "../db"
import { kv } from "../db/kv"
import { isDemoMode } from "../demo"
import {
  boardTasks,
  boards,
  calendarEvents,
  chats,
  diaryEntries,
  financeTransactions,
  goalEvents,
  goals,
  habitLogs,
  habits,
  people,
  personInteractions,
  reminders,
  runs,
  subChats,
} from "../db/schema"
import { parsePersonProfile } from "../../../shared/person-profile"
import { purgeStaleAdviceCache } from "./advice"
import { LlmUnavailableError, oneShotLlm } from "./hub-llm"
import { suggestable } from "./today-overview"
import { ownerTimeZone } from "./turn-context"
import { dayBounds, ymdInZone } from "./zoned-dates"
import { moduleOn } from "../modules/config"

export const DEFAULT_OWNER_TIME_ZONE = "Europe/Moscow"
export const DAY_ANALYTICS_KEY_PREFIX = "day_analytics:"
const KEY_PREFIX = DAY_ANALYTICS_KEY_PREFIX
const YMD = /^\d{4}-\d{2}-\d{2}$/

// ── types ────────────────────────────────────────────────────────────────

/** 0–10, or null when the day gives no basis for it. */
export type DayIndices = { mood: number | null; energy: number | null; stress: number | null; focus: number | null }

export type DayFacts = {
  date: string
  timeZone: string
  diary: Array<{ title: string; text: string; mood: number | null; energy: number | null; stress: number | null }>
  habits: { scheduled: number; done: number; doneNames: string[]; missedNames: string[]; extraNames: string[] }
  goals: Array<{ title: string; progress: number | null; events: string[] }>
  tasksDone: string[]
  remindersDone: string[]
  agentsDone: string[]
  events: string[]
  people: Array<{ name: string; type: string; summary: string }>
  money: Array<{ currency: string; spent: number; income: number; topCategories: string[] }>
}

export type DayAnalytics = {
  date: string
  generatedAt: number
  indices: DayIndices
  /** Deterministic: habits done / scheduled that day, 0–100 or null. */
  discipline: number | null
  summary: string
  recommendations: string[]
  /** Counts for the UI («3 записи · 4/5 привычек · 2 задачи»). */
  counts: { diary: number; habitsDone: number; habitsScheduled: number; tasks: number; agents: number; people: number }
}

export type DayAnalyticsResult =
  | { date: string; status: "ready"; analytics: DayAnalytics }
  | { date: string; status: "empty" }
  | { date: string; status: "missing" }
  | { date: string; status: "error"; error: string }

// ── time ─────────────────────────────────────────────────────────────────

export function analyticsTimeZone(): string {
  let zone: string | null = null
  try { zone = ownerTimeZone() } catch { zone = null }
  return zone && !/^(UTC|Etc\/UTC|GMT|Etc\/GMT)$/i.test(zone) ? zone : DEFAULT_OWNER_TIME_ZONE
}

export { dayBounds, ymdInZone }

function shiftDate(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number)
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10)
}

// ── facts ────────────────────────────────────────────────────────────────

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  try {
    const parsed = JSON.parse(raw || "[]")
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

function clean(text: string, max: number): string {
  const plain = text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain
}

function safe<T>(label: string, fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch (error) {
    console.warn(`[day-analytics] ${label} failed:`, error instanceof Error ? error.message : error)
    return fallback
  }
}

export function collectDayFacts(date: string, zone: string = analyticsTimeZone()): DayFacts {
  const { startMs, endMs } = dayBounds(date, zone)
  const start = new Date(startMs), end = new Date(endMs)
  const db = getDatabase()

  const diary = safe("diary", () => db.select({
    title: diaryEntries.title, content: diaryEntries.content, markdown: diaryEntries.contentMarkdown,
    mood: diaryEntries.mood, energy: diaryEntries.moodEnergy, stress: diaryEntries.moodStress,
  }).from(diaryEntries)
    .where(and(isNull(diaryEntries.deletedAt), eq(diaryEntries.spaceId, "diary-default"), gte(diaryEntries.createdAt, start), lte(diaryEntries.createdAt, end)))
    .orderBy(diaryEntries.createdAt).limit(8).all()
    .map((e) => ({ title: e.title, text: clean(e.markdown || e.content || "", 1800), mood: e.mood, energy: e.energy, stress: e.stress }))
    .filter((e) => e.text || e.mood != null), [])

  const habitFacts = safe("habits", () => {
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay()
    const good = db.select({ id: habits.id, name: habits.name, schedule: habits.schedule, isActive: habits.isActive, createdAt: habits.createdAt, archivedAt: habits.archivedAt })
      .from(habits).where(eq(habits.type, "good")).all()
      .filter((h) => (!h.createdAt || h.createdAt.getTime() <= endMs) && (!h.archivedAt || h.archivedAt.getTime() > startMs))
    const done = new Set(db.select({ habitId: habitLogs.habitId }).from(habitLogs).where(eq(habitLogs.date, date)).all().map((l) => l.habitId))
    const out = { scheduled: 0, done: 0, doneNames: [] as string[], missedNames: [] as string[], extraNames: [] as string[] }
    for (const h of good) {
      const scheduled = h.isActive === 1 && parseJsonArray<number>(h.schedule).includes(weekday)
      if (scheduled) {
        out.scheduled += 1
        if (done.has(h.id)) { out.done += 1; out.doneNames.push(h.name) } else out.missedNames.push(h.name)
      } else if (done.has(h.id)) out.extraNames.push(h.name)
    }
    return out
  }, { scheduled: 0, done: 0, doneNames: [], missedNames: [], extraNames: [] })

  const goalFacts = safe("goals", () => {
    const events = db.select({ goalId: goalEvents.goalId, kind: goalEvents.kind, body: goalEvents.body, value: goalEvents.value })
      .from(goalEvents).where(and(gte(goalEvents.createdAt, start), lte(goalEvents.createdAt, end))).all()
    const active = db.select({ id: goals.id, title: goals.title, currentValue: goals.currentValue, targetValue: goals.targetValue, status: goals.status, deletedAt: goals.deletedAt })
      .from(goals).where(isNull(goals.deletedAt)).all()
    const touched = new Set(events.map((e) => e.goalId))
    return active
      .filter((g) => g.status === "active" || touched.has(g.id))
      .slice(0, 8)
      .map((g) => ({
        title: g.title,
        progress: g.targetValue ? Math.round(Math.min(100, (g.currentValue / g.targetValue) * 100)) : null,
        events: events.filter((e) => e.goalId === g.id).map((e) => [e.kind, e.body, e.value != null ? String(e.value) : ""].filter(Boolean).join(": ")).slice(0, 5),
      }))
  }, [])

  const tasksDone = safe("tasks", () => db.select({ title: boardTasks.title }).from(boardTasks)
    .innerJoin(boards, eq(boardTasks.boardId, boards.id))
    .where(and(eq(boardTasks.completed, 1), isNull(boardTasks.deletedAt), isNull(boards.deletedAt), gte(boardTasks.updatedAt, start), lte(boardTasks.updatedAt, end)))
    .limit(20).all().map((t) => t.title), [])

  const remindersDone = safe("reminders", () => db.select({ title: reminders.title }).from(reminders)
    .where(and(gte(reminders.completedAt, start), lte(reminders.completedAt, end))).limit(20).all().map((r) => r.title), [])

  const agentsDone = safe("agents", () => {
    const rows = db.select({ subChatId: runs.subChatId, chatId: runs.chatId }).from(runs)
      .where(and(isNull(runs.parentRunId), gte(runs.finishedAt, startMs), lte(runs.finishedAt, endMs), eq(runs.status, "completed")))
      .orderBy(desc(runs.finishedAt)).limit(100).all()
    const seen = new Set<string>(), titles: string[] = []
    for (const r of rows) {
      if (!r.subChatId || seen.has(r.subChatId) || titles.length >= 10) continue
      seen.add(r.subChatId)
      const chat = db.select({ name: chats.name, kind: chats.kind }).from(chats).where(eq(chats.id, r.chatId)).get()
      if (chat?.kind === "hub") continue
      const sub = db.select({ name: subChats.name }).from(subChats).where(eq(subChats.id, r.subChatId)).get()
      // i18n-ignore: prompt and facts sent to the AI model
      titles.push(sub?.name?.trim() || chat?.name?.trim() || "Без названия")
    }
    return titles
  }, [])

  const events = safe("calendar", () => db.select({ title: calendarEvents.title }).from(calendarEvents)
    .where(and(gte(calendarEvents.startAt, start), lte(calendarEvents.startAt, end))).limit(10).all().map((e) => e.title), [])

  const peopleFacts = safe("people", () => {
    const rows = db.select({ personId: personInteractions.personId, type: personInteractions.type, summary: personInteractions.summary })
      .from(personInteractions).where(and(gte(personInteractions.happenedAt, start), lte(personInteractions.happenedAt, end))).limit(30).all()
    if (!rows.length) return []
    const persons = db.select({ id: people.id, name: people.name, relationship: people.relationship, tags: people.tags, profile: people.profile })
      .from(people).where(inArray(people.id, [...new Set(rows.map((r) => r.personId))])).all()
    // Exes, «не общаться», blocked, deceased and «не предлагать» never reach the model.
    const allowed = new Map(persons
      .filter((p) => p.relationship !== "self" && suggestable({ relationship: p.relationship, tags: parseJsonArray<string>(p.tags), hideFromHome: parsePersonProfile(p.profile).hideFromHome }))
      .map((p) => [p.id, p.name]))
    return rows.filter((r) => allowed.has(r.personId)).slice(0, 10)
      .map((r) => ({ name: allowed.get(r.personId)!, type: r.type, summary: clean(r.summary, 300) }))
  }, [])

  const money = safe("money", () => {
    const currencyOf = new Map<string, string>()
    for (const a of getSqlite().prepare(`SELECT id, currency FROM finance_accounts`).all() as Array<{ id: string; currency: string }>) currencyOf.set(a.id, a.currency)
    const rows = db.select({ type: financeTransactions.type, amount: financeTransactions.amount, category: financeTransactions.category, accountId: financeTransactions.accountId })
      .from(financeTransactions).where(and(isNull(financeTransactions.deletedAt), gte(financeTransactions.date, start), lte(financeTransactions.date, end))).all()
    const by = new Map<string, { currency: string; spent: number; income: number; cats: Map<string, number> }>()
    for (const r of rows) {
      const currency = (r.accountId && currencyOf.get(r.accountId)) || "RUB"
      const b = by.get(currency) ?? { currency, spent: 0, income: 0, cats: new Map() }
      if (r.type === "expense") {
        b.spent += r.amount / 100
        // i18n-ignore: prompt and facts sent to the AI model
        const cat = r.category || "без категории"
        b.cats.set(cat, (b.cats.get(cat) ?? 0) + r.amount / 100)
      }
      if (r.type === "income") b.income += r.amount / 100
      by.set(currency, b)
    }
    return [...by.values()].filter((b) => b.spent || b.income).map((b) => ({
      currency: b.currency, spent: Math.round(b.spent), income: Math.round(b.income),
      topCategories: [...b.cats.entries()].sort((a, c) => c[1] - a[1]).slice(0, 3).map(([c]) => c),
    }))
  }, [])

  return { date, timeZone: zone, diary, habits: habitFacts, goals: goalFacts, tasksDone, remindersDone, agentsDone, events, people: peopleFacts, money }
}

/** Nothing happened worth analysing (no model call for an empty day). */
export function isEmptyDay(f: DayFacts): boolean {
  return !f.diary.length && !f.habits.scheduled && !f.habits.done && !f.habits.extraNames.length && !f.tasksDone.length && !f.remindersDone.length
    && !f.agentsDone.length && !f.people.length && !f.money.length && !f.goals.some((g) => g.events.length)
}

// ── model ────────────────────────────────────────────────────────────────

// i18n-ignore: prompt and facts sent to the AI model
const SYSTEM = `Ты — аналитик дня в личном приложении Gora. По фактам одного прошедшего дня (JSON) оцени состояние человека и дай выводы.
Ответь ТОЛЬКО JSON без пояснений и без markdown:
{"mood":0-10|null,"energy":0-10|null,"stress":0-10|null,"focus":0-10|null,"summary":"…","recommendations":["…"]}
Правила:
- mood/energy/stress — по тексту дневника и самооценкам (mood/energy/stress в записях, шкала 1–5). Нет дневника и самооценок → null. Не угадывай.
- focus — по сделанному: привычки по расписанию, задачи, работа агентов, шаги к целям. Совсем нет данных → null.
- summary — 2–4 коротких предложения на русском, на «ты», живым языком: что было в этот день, что получилось, что нет. Только факты из JSON, никаких выдумок, лозунгов и общих фраз.
- recommendations — 1–2 конкретных шага на завтра, привязанных к фактам (имя привычки, цели, человека). Без «как ИИ», без нравоучений.
- Имена людей бери только из JSON.`

export function parseModelAnswer(text: string): { indices: DayIndices; summary: string; recommendations: string[] } {
  const match = text.match(/\{[\s\S]*\}/)
  if (!match) throw new LlmUnavailableError(tm("srvLife.analytics.badFormat"))
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(match[0]) as Record<string, unknown>
  } catch {
    throw new LlmUnavailableError(tm("srvLife.analytics.badFormat"))
  }
  const index = (v: unknown): number | null => {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN
    return Number.isFinite(n) ? Math.max(0, Math.min(10, Math.round(n * 10) / 10)) : null
  }
  const summary = typeof raw.summary === "string" ? raw.summary.trim().slice(0, 900) : ""
  if (!summary) throw new LlmUnavailableError(tm("srvLife.analytics.noOutput"))
  const recommendations = (Array.isArray(raw.recommendations) ? raw.recommendations : [])
    .filter((r): r is string => typeof r === "string" && !!r.trim())
    .map((r) => r.trim().slice(0, 300))
    .slice(0, 2)
  return { indices: { mood: index(raw.mood), energy: index(raw.energy), stress: index(raw.stress), focus: index(raw.focus) }, summary, recommendations }
}

function factsForModel(f: DayFacts): string {
  const weekday = new Intl.DateTimeFormat("ru-RU", { weekday: "long", timeZone: "UTC" }).format(new Date(`${f.date}T12:00:00Z`))
  const { timeZone: _zone, ...facts } = f
  return JSON.stringify({ ...facts, weekday }, null, 1)
}

// ── store ────────────────────────────────────────────────────────────────

export function readDayAnalytics(date: string): DayAnalytics | null {
  try {
    const parsed = kv.getJson<DayAnalytics>(`${KEY_PREFIX}${date}`)
    return parsed?.summary ? parsed : null
  } catch {
    return null
  }
}

function writeDayAnalytics(a: DayAnalytics) {
  kv.setJson(`${KEY_PREFIX}${a.date}`, a)
}

/** Dates (newest first) that have stored analytics, for the day navigator. */
export function listAnalyticsDates(limit = 60): string[] {
  try {
    return kv.listPrefix(KEY_PREFIX, { order: "desc", limit }).map((entry) => entry.key.slice(KEY_PREFIX.length))
  } catch {
    return []
  }
}

// ── API ──────────────────────────────────────────────────────────────────

export function assertDate(date: string): void {
  if (!YMD.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw new Error(tm("srvLife.analytics.badDate"))
}

/** Stored analytics, or whether the day is empty / not generated yet. Never calls the model. */
export function getDayAnalytics(date: string): DayAnalyticsResult {
  assertDate(date)
  const stored = readDayAnalytics(date)
  if (stored) return { date, status: "ready", analytics: stored }
  return isEmptyDay(collectDayFacts(date)) ? { date, status: "empty" } : { date, status: "missing" }
}

const inflight = new Map<string, Promise<DayAnalyticsResult>>()

/** Generate (or regenerate) one day. A model failure is returned, never stored. */
export function generateDayAnalytics(date: string, options: { force?: boolean; now?: number } = {}): Promise<DayAnalyticsResult> {
  assertDate(date)
  const zone = analyticsTimeZone()
  if (date > ymdInZone(options.now ?? Date.now(), zone)) return Promise.resolve({ date, status: "error", error: tm("srvLife.analytics.future") })
  if (!options.force) {
    const stored = readDayAnalytics(date)
    if (stored) return Promise.resolve({ date, status: "ready", analytics: stored })
  }
  const running = inflight.get(date)
  if (running) return running
  const job = (async (): Promise<DayAnalyticsResult> => {
    const facts = collectDayFacts(date, zone)
    if (isEmptyDay(facts)) return { date, status: "empty" }
    let parsed: ReturnType<typeof parseModelAnswer>
    try {
      // validate: a non-Claude answer in the wrong format is asked again on Claude.
      parsed = parseModelAnswer(await oneShotLlm({ system: SYSTEM, user: factsForModel(facts), timeoutMs: 120_000, validate: (text) => { parseModelAnswer(text) } }))
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      console.warn(`[day-analytics] ${date} failed: ${reason}`)
      return { date, status: "error", error: tm("srvLife.analytics.unavailable", { reason }) }
    }
    const analytics: DayAnalytics = {
      date,
      generatedAt: Date.now(),
      indices: parsed.indices,
      discipline: facts.habits.scheduled ? Math.round((facts.habits.done / facts.habits.scheduled) * 100) : null,
      summary: parsed.summary,
      recommendations: parsed.recommendations,
      counts: {
        diary: facts.diary.length, habitsDone: facts.habits.done, habitsScheduled: facts.habits.scheduled,
        tasks: facts.tasksDone.length + facts.remindersDone.length, agents: facts.agentsDone.length, people: facts.people.length,
      },
    }
    writeDayAnalytics(analytics)
    return { date, status: "ready", analytics }
  })().finally(() => inflight.delete(date))
  inflight.set(date, job)
  return job
}

// ── nightly ──────────────────────────────────────────────────────────────

let nightly: ReturnType<typeof setInterval> | null = null
const attempts = new Map<string, number>()

/** One nightly tick: after 00:30 in the owner's zone, make sure yesterday exists. */
export async function nightlyTick(now: number = Date.now()): Promise<DayAnalyticsResult | null> {
  if (isDemoMode()) return null
  // The analytics module is off: nothing runs (checked on every tick, so turning it on resumes the nightly run).
  if (!moduleOn("analytics")) return null
  const zone = analyticsTimeZone()
  const today = ymdInZone(now, zone)
  const { startMs } = dayBounds(today, zone)
  if (now - startMs < 30 * 60_000) return null
  const yesterday = shiftDate(today, -1)
  if (readDayAnalytics(yesterday)) return null
  const tried = attempts.get(yesterday) ?? 0
  if (tried >= 3) return null
  attempts.set(yesterday, tried + 1)
  const result = await generateDayAnalytics(yesterday, { now })
  console.log(`[day-analytics] nightly ${yesterday}: ${result.status}${result.status === "error" ? ` (${result.error})` : ""}`)
  return result
}

export function startDayAnalyticsRunner(): void {
  // Demo mode: no nightly analytics.
  if (nightly || isDemoMode()) return
  const removed = purgeStaleAdviceCache()
  if (removed) console.log(`[day-analytics] purged ${removed} canned advice tips`)
  const tick = () => { void nightlyTick().catch((error) => console.warn("[day-analytics] nightly tick failed:", error)) }
  setTimeout(tick, 60_000).unref?.()
  nightly = setInterval(tick, 20 * 60_000)
  nightly.unref?.()
}

export function stopDayAnalyticsRunner(): void {
  if (nightly) clearInterval(nightly)
  nightly = null
}

