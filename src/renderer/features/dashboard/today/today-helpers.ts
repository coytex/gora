/**
 * Pure helpers for the Today page: Russian date/time labels, the confetti
 * trigger, day progress, what to say about a goal or a person. No React, no
 * tRPC — all unit-testable. Every label here states a fact from the data or
 * returns null; there are no slogans.
 */
import { currentIntlLocale, translate } from "../../../lib/i18n"

export type HabitLike = { id: string; dueToday: boolean; doneToday: boolean }

/**
 * Confetti fires when the habit being checked is the last due-and-undone one
 * for the day. `habits` is the state BEFORE the toggle.
 */
export function isLastDueHabitJustChecked(habits: HabitLike[], toggledId: string): boolean {
  const toggled = habits.find((h) => h.id === toggledId)
  if (!toggled || !toggled.dueToday || toggled.doneToday) return false
  return habits.every((h) => h.id === toggledId || !h.dueToday || h.doneToday)
}

/** "пятница, 24 октября" → "Пятница, 24 октября" */
export function formatDayTitle(date: Date): string {
  const raw = date.toLocaleDateString(currentIntlLocale(), { weekday: "long", day: "numeric", month: "long" })
  return raw.charAt(0).toUpperCase() + raw.slice(1)
}

export function formatTime(date: Date): string {
  return date.toLocaleTimeString(currentIntlLocale(), { hour: "2-digit", minute: "2-digit" })
}

export function toDate(value: Date | string | number | null | undefined): Date | null {
  if (value == null) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** "весь день" | "14:30" | "14:30–15:00" */
export function formatEventTime(
  startAt: Date | string | number,
  endAt: Date | string | number | null | undefined,
  allDay: number | boolean,
): string {
  if (allDay === 1 || allDay === true) return translate("hub.today.allDay")
  const start = toDate(startAt)
  if (!start) return ""
  const end = toDate(endAt)
  if (end && end.getTime() > start.getTime()) return `${formatTime(start)}–${formatTime(end)}`
  return formatTime(start)
}

export type EventLike = {
  kind: "event" | "boardTask"
  startAt: Date | string | number | null
  endAt?: Date | string | number | null
  allDay?: number | boolean
}

/** Today's calendar events (not board tasks) that have not ended yet. */
export function countEventsLeft(entries: EventLike[], nowMs: number): number {
  let left = 0
  for (const entry of entries) {
    if (entry.kind !== "event") continue
    if (entry.allDay === 1 || entry.allDay === true) {
      left += 1
      continue
    }
    const start = toDate(entry.startAt)
    if (!start) continue
    const end = toDate(entry.endAt) ?? new Date(start.getTime() + 60 * 60 * 1000)
    if (end.getTime() > nowMs) left += 1
  }
  return left
}

/** "HH:mm" of the next timed event that has not started yet, or null. */
export function nextEventTime(entries: EventLike[], nowMs: number): string | null {
  let best: Date | null = null
  for (const entry of entries) {
    if (entry.kind !== "event" || entry.allDay === 1 || entry.allDay === true) continue
    const start = toDate(entry.startAt)
    if (!start || start.getTime() <= nowMs) continue
    if (!best || start.getTime() < best.getTime()) best = start
  }
  return best ? formatTime(best) : null
}

/** An event is "past" once it has ended (one hour after start when no end is set). */
export function eventIsPast(entry: EventLike, nowMs: number): boolean {
  if (entry.kind !== "event" || entry.allDay === 1 || entry.allDay === true) return false
  const start = toDate(entry.startAt)
  if (!start) return false
  const end = toDate(entry.endAt) ?? new Date(start.getTime() + 60 * 60 * 1000)
  return end.getTime() < nowMs
}

/** "только что" | "40 с" | "12 мин" | "1 ч 05 мин" */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 10) return translate("hub.today.justNow")
  if (seconds < 60) return translate("hub.today.seconds", { count: seconds })
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return translate("hub.today.minutes", { count: minutes })
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return translate("hub.today.hoursMinutes", { hours, minutes: String(rest).padStart(2, "0") })
}

/** "ждёт ответа с сегодня" | "ждёт ответа 3 дня" */
export function followUpLabel(overdueDays: number): string {
  if (overdueDays <= 0) return translate("hub.today.followUpToday")
  return translate("hub.today.followUp", { count: overdueDays })
}

/** "сегодня" | "завтра" | "через 5 дней" */
export function inDaysLabel(inDays: number): string {
  if (inDays <= 0) return translate("hub.today.dayToday")
  if (inDays === 1) return translate("hub.today.dayTomorrow")
  return translate("hub.today.inDays", { count: inDays })
}

/** "день рождения завтра, исполняется 30" */
export function birthdayLabel(inDays: number, turns: number | null): string {
  const when = inDaysLabel(inDays)
  return turns != null ? translate("hub.today.birthdayTurns", { when, turns }) : translate("hub.today.birthday", { when })
}

/** "Анна Петрова" → "ГО"; "Мама" → "М" */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return "·"
  const first = parts[0]!.charAt(0)
  const second = parts.length > 1 ? parts[parts.length - 1]!.charAt(0) : ""
  return (first + second).toUpperCase()
}

export type GoalLike = { pct: number | null; nextStep: string | null; daysLeft: number | null }

/** A goal earns a place on the page only when it moved or has a concrete next step. */
export function visibleGoals<T extends GoalLike>(goals: T[]): T[] {
  return goals.filter((g) => (g.pct != null && g.pct > 0) || !!g.nextStep?.trim())
}

/**
 * Goal deadline as a calm note. Overdue is a prompt to update the date, not an
 * alarm; null when there is no deadline.
 */
export function deadlineNote(daysLeft: number | null): { text: string; overdue: boolean } | null {
  if (daysLeft == null) return null
  if (daysLeft < 0) return { text: translate("hub.today.deadlinePassed"), overdue: true }
  if (daysLeft === 0) return { text: translate("hub.today.deadlineToday"), overdue: false }
  if (daysLeft === 1) return { text: translate("hub.today.deadlineTomorrow"), overdue: false }
  return { text: translate("hub.today.daysLeft", { count: daysLeft }), overdue: false }
}

export type DayProgress =
  | { kind: "none" }
  | { kind: "ahead"; total: number; label: string }
  | { kind: "partial"; done: number; total: number; fraction: number }
  | { kind: "complete"; total: number }

/**
 * The masthead number. Nothing planned → nothing; nothing done yet → the plain
 * count of things ahead (never «0 из N»); otherwise «done из total».
 */
export function dayProgress(ring: { done: number; total: number }): DayProgress {
  if (ring.total <= 0) return { kind: "none" }
  if (ring.done <= 0) return { kind: "ahead", total: ring.total, label: translate("hub.today.thingsAhead", { count: ring.total }) }
  if (ring.done >= ring.total) return { kind: "complete", total: ring.total }
  return { kind: "partial", done: ring.done, total: ring.total, fraction: ring.done / ring.total }
}

/** Habits running-head meta: null when nothing is due or nothing is done yet. */
export function habitsMeta(ring: { done: number; total: number }): string | null {
  if (ring.total <= 0) return null
  if (ring.done <= 0) return translate("hub.today.habitsDue", { count: ring.total })
  if (ring.done >= ring.total) return translate("hub.today.allChecked")
  return translate("hub.today.ofTotal", { done: ring.done, total: ring.total })
}

/** "сегодня, 09:12" | "вчера, 23:40" | "21 октября" */
export function diaryWhen(at: Date | string, now: Date): string {
  const date = toDate(at)
  if (!date) return ""
  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((dayStart(now) - dayStart(date)) / 86_400_000)
  if (days === 0) return translate("hub.today.todayAt", { time: formatTime(date) })
  if (days === 1) return translate("hub.today.yesterdayAt", { time: formatTime(date) })
  return date.toLocaleDateString(currentIntlLocale(), { day: "numeric", month: "long" })
}

/** The quotation is one line; long ones are cut at a word with an ellipsis. */
export function clampQuote(line: string, max = 160): string {
  const text = line.trim().replace(/\s+/g, " ")
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const atWord = cut.lastIndexOf(" ")
  return `${(atWord > max * 0.6 ? cut.slice(0, atWord) : cut).replace(/[,.;:—-]+$/, "")}…`
}

export function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toLocaleString(currentIntlLocale(), { maximumFractionDigits: 1 })
}

/** Weather: "+12°, облачно" (temperature rounded, sign kept for negatives). */
export function weatherLabel(weather: { temperatureC: number; conditions: string | null }): string {
  const t = Math.round(weather.temperatureC)
  const temp = t > 0 ? `+${t}°` : `${t}°`
  return weather.conditions?.trim() ? `${temp}, ${weather.conditions.trim().toLowerCase()}` : temp
}

export function providerLabel(provider: string): string {
  const map: Record<string, string> = { claude: "Claude", codex: "Codex", cursor: "Cursor", kimi: "Kimi" }
  return map[provider] ?? provider
}

// i18n-ignore: matches Russian and English date words in titles stored in the data
const DATE_WORD = /^(mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*$|^(понедельник|вторник|среда|четверг|пятница|суббота|воскресенье|января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря|г)$/

/** An empty or auto-generated date title («Saturday, October 24, 2026», «24.10.2026»): show the time instead. */
export function isDateLikeTitle(title: string): boolean {
  const t = title.trim()
  if (!t) return true
  if (!/(19|20)\d{2}/.test(t)) return false
  const words = t.toLowerCase().replace(/[\d.,:/-]+/g, " ").split(/\s+/).filter(Boolean)
  return words.every((w) => DATE_WORD.test(w))
}

/** «Москва, Москва» → «Москва»: drop repeated parts of a place. */
export function placeLabel(place: string): string {
  const parts = place.split(",").map((p) => p.trim()).filter(Boolean)
  return parts.filter((p, i) => parts.findIndex((q) => q.toLowerCase() === p.toLowerCase()) === i).join(", ")
}

// ── week ahead ───────────────────────────────────────────────────────────

export type WeekAheadItem = {
  kind: "reminder" | "event" | "task" | "payment"
  id: string
  title: string
  at: string
  allDay: boolean
  amount: number | null
  currency: string | null
}

export type WeekAheadGroup = {
  key: string
  label: string
  items: Array<WeekAheadItem & { time: string; money: string | null }>
}

/** "Вт, 27 окт" — the short weekday and the short month, no trailing dot. */
export function weekDayLabel(date: Date): string {
  const raw = date.toLocaleDateString(currentIntlLocale(), { weekday: "short", day: "numeric", month: "short" }).replace(/\./g, "")
  return raw.charAt(0).toUpperCase() + raw.slice(1)
}

/** Minor units → "1 500 ₽" (ru-RU, whole units). Unknown currency → the code. */
export function formatMoney(minor: number, currency: string | null): string {
  const value = minor / 100
  try {
    return new Intl.NumberFormat(currentIntlLocale(), { style: "currency", currency: currency || "RUB", maximumFractionDigits: 0, minimumFractionDigits: 0 }).format(value)
  } catch {
    return `${Math.round(value).toLocaleString(currentIntlLocale())} ${currency ?? ""}`.trim()
  }
}

/** Items after today, grouped by local day in order; each item carries its time column and serif amount. */
export function groupWeekAhead(items: WeekAheadItem[], nowMs: number): WeekAheadGroup[] {
  const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
  const todayKey = dayKey(new Date(nowMs))
  const sorted = items
    .map((item) => ({ item, date: toDate(item.at) }))
    .filter((x): x is { item: WeekAheadItem; date: Date } => x.date != null && dayKey(x.date) > todayKey)
    .sort((a, b) => a.date.getTime() - b.date.getTime())
  const groups: WeekAheadGroup[] = []
  for (const { item, date } of sorted) {
    const key = dayKey(date)
    let group = groups[groups.length - 1]
    if (!group || group.key !== key) {
      group = { key, label: weekDayLabel(date), items: [] }
      groups.push(group)
    }
    const time = item.allDay ? translate("hub.today.allDay") : item.kind === "payment" && date.getHours() === 0 && date.getMinutes() === 0 ? "" : formatTime(date)
    const money = item.kind === "payment" && item.amount != null ? formatMoney(item.amount, item.currency) : null
    group.items.push({ ...item, time, money })
  }
  return groups
}

// ── money ────────────────────────────────────────────────────────────────

export type MoneyLike = {
  month: Array<{ currency: string; spent: number; income: number }>
  balances?: Array<{ currency: string; balance: number }>
  nextPayment: { name: string; date: string; amount: number; currency: string; daysLeft: number } | null
}

/** "октябрь" — the month name in the genitive-free nominative form. */
export function monthName(date: Date): string {
  return date.toLocaleDateString(currentIntlLocale(), { month: "long" }).toLowerCase()
}

/**
 * One line about money: «октябрь: потрачено 1 500 ₽ · доход 20 000 ₽ · следующий платёж 3 ноя — 12 000 ₽».
 * Zero parts are left out; null when there is nothing to say.
 */
export function moneyLine(money: MoneyLike | null | undefined, now: Date): string | null {
  if (!money) return null
  const parts: string[] = []
  const spent = money.month.filter((m) => m.spent > 0).map((m) => formatMoney(m.spent, m.currency))
  const income = money.month.filter((m) => m.income > 0).map((m) => formatMoney(m.income, m.currency))
  if (spent.length) parts.push(translate("hub.today.spent", { amount: spent.join(" + ") }))
  if (income.length) parts.push(translate("hub.today.income", { amount: income.join(" + ") }))
  if (money.nextPayment) {
    const date = toDate(money.nextPayment.date)
    const when = date
      ? money.nextPayment.daysLeft <= 0
        ? translate("hub.today.dayToday")
        : money.nextPayment.daysLeft === 1
          ? translate("hub.today.dayTomorrow")
          : date.toLocaleDateString(currentIntlLocale(), { day: "numeric", month: "short" }).replace(/\./g, "")
      : ""
    const amount = formatMoney(money.nextPayment.amount, money.nextPayment.currency)
    parts.push(when ? translate("hub.today.nextPaymentOn", { when, amount }) : translate("hub.today.nextPayment", { amount }))
  }
  if (parts.length === 0) return null
  return `${monthName(now)}: ${parts.join(" · ")}`
}

// ── people ───────────────────────────────────────────────────────────────

export type PeopleReason = "followup" | "birthday" | "silence"

/** "ждёт ответа 3 дня" | "день рождения через 2 дня" | "не общались 84 дня" */
export function peopleFact(reason: PeopleReason, days: number | null): string {
  switch (reason) {
    case "followup":
      return followUpLabel(days ?? 0)
    case "birthday":
      return translate("hub.today.birthday", { when: inDaysLabel(days ?? 0) })
    case "silence":
      return days != null && days > 0 ? translate("hub.today.silence", { count: days }) : translate("hub.today.silenceLong")
  }
}

// ── habits month strip ───────────────────────────────────────────────────

export type MonthCell = { done: boolean; today: boolean; weekStart: boolean; date: Date }

/**
 * The 35-day strip for one habit, oldest first: each cell knows whether it is
 * today and whether it opens a week (Monday), so the strip can mark weeks.
 * A short or missing list is padded on the left with empty cells.
 */
export function monthStrip(month: boolean[] | null | undefined, today: Date, length = 35): MonthCell[] {
  const values = (month ?? []).slice(-length)
  const padded = Array.from({ length: Math.max(0, length - values.length) }, () => false).concat(values)
  return padded.map((done, i) => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (length - 1 - i))
    return { done, today: i === length - 1, weekStart: date.getDay() === 1, date }
  })
}

/** "12 из 35" days done in the strip; null when nothing was done (no zeros). */
export function monthStripMeta(month: boolean[] | null | undefined): string | null {
  const done = (month ?? []).filter(Boolean).length
  return done > 0 ? translate("hub.today.ofTotal", { done, total: (month ?? []).length }) : null
}

// ── agents ───────────────────────────────────────────────────────────────

/** A run's status as one calm word. */
export function agentStatusLabel(status: string): string {
  switch (status) {
    case "running":
    case "queued":
    case "needs_input":
    case "stalled":
      return translate("hub.today.statusRunning")
    case "completed":
    case "done":
      return translate("hub.today.statusDone")
    case "failed":
    case "crashed":
      return translate("hub.today.statusFailed")
    case "cancelled":
    case "interrupted":
    case "stopped":
      return translate("hub.today.statusCancelled")
    default:
      return status
  }
}

// ── diary ────────────────────────────────────────────────────────────────

/** "24 октября 2026" — the title of a quick diary entry. */
export function diaryEntryTitle(date: Date): string {
  return date.toLocaleDateString(currentIntlLocale(), { day: "numeric", month: "long", year: "numeric" }).replace(/\s*г\.?$/, "") // i18n-ignore: strips the Russian year suffix from Intl output
}

/** "1 из 2" | "все 3" — the masthead count next to the progress line. */
export function progressText(progress: DayProgress): string | null {
  switch (progress.kind) {
    case "none":
      return null
    case "ahead":
      return progress.label
    case "partial":
      return translate("hub.today.ofTotal", { done: progress.done, total: progress.total })
    case "complete":
      return translate("hub.today.allTotal", { total: progress.total })
  }
}

/** The strip split into calendar weeks (Monday starts a week), oldest first. */
export function stripWeeks(cells: MonthCell[]): MonthCell[][] {
  const weeks: MonthCell[][] = []
  for (const cell of cells) {
    if (weeks.length === 0 || cell.weekStart) weeks.push([])
    weeks[weeks.length - 1]!.push(cell)
  }
  return weeks
}

/** Tooltip for one strip cell: «пн, 20 окт — отмечено». */
export function stripCellTitle(cell: MonthCell): string {
  const day = cell.today ? translate("hub.today.dayToday") : cell.date.toLocaleDateString(currentIntlLocale(), { weekday: "short", day: "numeric", month: "short" }).replace(/\./g, "")
  return translate(cell.done ? "hub.today.cellDone" : "hub.today.cellNone", { day })
}
