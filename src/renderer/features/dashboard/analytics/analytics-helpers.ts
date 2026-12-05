/**
 * Pure helpers for «Аналитика дня» (the Today «Вчера» block and the per-day
 * page): local dates, the Russian day title, the indices row and the facts line.
 */
import { currentIntlLocale, formatNumber, translate } from "../../../lib/i18n"

export type DayIndices = { mood: number | null; energy: number | null; stress: number | null; focus: number | null }

export type DayAnalytics = {
  date: string
  generatedAt: number
  indices: DayIndices
  discipline: number | null
  summary: string
  recommendations: string[]
  counts: { diary: number; habitsDone: number; habitsScheduled: number; tasks: number; agents: number; people: number }
}

export type DayAnalyticsResult =
  | { date: string; status: "ready"; analytics: DayAnalytics }
  | { date: string; status: "empty" }
  | { date: string; status: "missing" }
  | { date: string; status: "error"; error: string }

/** YYYY-MM-DD of a local date. */
export function localYmd(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export function shiftYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number)
  return localYmd(new Date(y!, m! - 1, d! + days))
}

export function yesterdayYmd(now: Date): string {
  return shiftYmd(localYmd(now), -1)
}

/** «Суббота, 24 октября» (+ the year when it is not the current one). */
export function dayTitle(ymd: string, now: Date): string {
  const [y, m, d] = ymd.split("-").map(Number)
  const date = new Date(y!, m! - 1, d!)
  const text = new Intl.DateTimeFormat(currentIntlLocale(), { weekday: "long", day: "numeric", month: "long", ...(y !== now.getFullYear() ? { year: "numeric" } : {}) }).format(date)
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** «Вчера» / «Сегодня» / «Позавчера», else null. */
export function relativeDay(ymd: string, now: Date): string | null {
  const today = localYmd(now)
  if (ymd === today) return translate("common.today")
  if (ymd === shiftYmd(today, -1)) return translate("common.yesterday")
  if (ymd === shiftYmd(today, -2)) return translate("finance.analytics.dayBeforeYesterday")
  return null
}

export type IndexCell = { key: keyof DayIndices; label: string; value: string; fraction: number }

const INDEX_KEYS: Array<keyof DayIndices> = ["mood", "energy", "stress", "focus"]

/** Only the indices the model could judge: an unknown one is left out, never shown as 0. */
export function indexCells(indices: DayIndices): IndexCell[] {
  return INDEX_KEYS.flatMap((key) => {
    const v = indices[key]
    if (v == null || !Number.isFinite(v)) return []
    const rounded = Math.round(v * 10) / 10
    return [{ key, label: translate(`finance.analytics.indices.${key}`), value: formatNumber(rounded, { maximumFractionDigits: 1 }), fraction: Math.max(0, Math.min(1, rounded / 10)) }]
  })
}

/** «2 записи · привычки 4 из 5 · 3 задачи · 2 агента · 1 человек» — only the non-zero facts. */
export function factsLine(counts: DayAnalytics["counts"]): string | null {
  const parts: string[] = []
  if (counts.diary) parts.push(translate("finance.analytics.facts.diary", { count: counts.diary }))
  if (counts.habitsScheduled) parts.push(translate("finance.analytics.facts.habits", { done: counts.habitsDone, total: counts.habitsScheduled }))
  if (counts.tasks) parts.push(translate("finance.analytics.facts.tasks", { count: counts.tasks }))
  if (counts.agents) parts.push(translate("finance.analytics.facts.agents", { count: counts.agents }))
  if (counts.people) parts.push(translate("finance.analytics.facts.people", { count: counts.people }))
  return parts.length ? parts.join(" · ") : null
}

/** «Собрано в 00:41» / «Собрано 25 октября в 09:12». */
export function generatedLine(at: number, now: Date): string {
  const d = new Date(at)
  const locale = currentIntlLocale()
  const time = d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
  if (localYmd(d) === localYmd(now)) return translate("finance.analytics.generatedToday", { time })
  return translate("finance.analytics.generatedOn", { date: d.toLocaleDateString(locale, { day: "numeric", month: "long" }), time })
}

/**
 * The report's footer as one sentence-case line: «2 записи · привычки 4 из 5 ·
 * собрано в 00:41», or «Привычки 4 из 5 · собрано в 00:41» when the facts start
 * with a word.
 */
export function footerLine(facts: string | null, generated: string): string {
  const parts = facts ? [facts, generated.charAt(0).toLowerCase() + generated.slice(1)] : [generated]
  const line = parts.join(" · ")
  return line.charAt(0).toUpperCase() + line.slice(1)
}

/** The last `days` dates ending at `end` (oldest first), for the day strip. */
export function stripDays(end: string, days: number): string[] {
  return Array.from({ length: days }, (_, i) => shiftYmd(end, i - days + 1))
}
