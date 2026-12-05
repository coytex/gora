/**
 * How limits read in the interface, in either language: window names,
 * "62 %, resets in 1 h 20 min", the freshness line and the human limit-error
 * message. Callers pass their translator (`useT()`, `tm`) and locale; tests
 * pin `timeZone`.
 */
import { intlLocale, type Locale, type Translate } from "./i18n"
import type { LimitCredits, LimitWindow } from "./usage-limits"

export interface LimitFormatOptions {
  t: Translate
  locale: Locale
  now: number
  /** IANA zone for clock times; the runtime's own zone when omitted. */
  timeZone?: string
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** "1 ч 20 мин", "2 д 3 ч", "< 1 мин". */
export function formatLimitDuration(ms: number, t: Translate): string {
  if (ms < MINUTE) return t("limits.duration.lessThanMinute")
  const days = Math.floor(ms / DAY)
  const hours = Math.floor((ms % DAY) / HOUR)
  const minutes = Math.floor((ms % HOUR) / MINUTE)
  if (days > 0) return hours > 0 ? t("limits.duration.daysHours", { days, hours }) : t("limits.duration.days", { days })
  if (hours > 0) return minutes > 0 ? t("limits.duration.hoursMinutes", { hours, minutes }) : t("limits.duration.hours", { hours })
  return t("limits.duration.minutes", { minutes })
}

function dayIndex(epoch: number, timeZone: string | undefined): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(new Date(epoch))
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value)
  return Math.round(Date.UTC(get("year"), get("month") - 1, get("day")) / DAY)
}

function clock(epoch: number, options: LimitFormatOptions): string {
  return new Intl.DateTimeFormat(intlLocale(options.locale), { timeZone: options.timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(epoch))
}

/**
 * A moment as the owner reads it: "15:40" today, "завтра 10:00", "пн 10:00"
 * within a week, "9 нояб. 10:00" later.
 */
export function formatLimitMoment(epoch: number, options: LimitFormatOptions): string {
  const moment = momentParts(epoch, options)
  return options.t(`limits.moment.${moment.type}`, moment)
}

type MomentParts = { type: "today" | "tomorrow" | "weekday" | "date"; time: string; weekday?: string; weekdayIn?: string; date?: string }

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

function momentParts(epoch: number, options: LimitFormatOptions): MomentParts {
  const days = dayIndex(epoch, options.timeZone) - dayIndex(options.now, options.timeZone)
  const time = clock(epoch, options)
  if (days === 0) return { type: "today", time }
  if (days === 1) return { type: "tomorrow", time }
  if (days > 1 && days < 7) {
    const index = WEEKDAYS.indexOf(new Intl.DateTimeFormat("en-US", { timeZone: options.timeZone, weekday: "short" }).format(new Date(epoch)))
    // Short names and "в пн / во вт" come from the language pack.
    return { type: "weekday", time, weekday: options.t(`limits.weekday.${index}`), weekdayIn: options.t(`limits.weekdayIn.${index}`) }
  }
  return { type: "date", time, date: new Intl.DateTimeFormat(intlLocale(options.locale), { timeZone: options.timeZone, day: "numeric", month: "short" }).format(new Date(epoch)) }
}

/** "сброс через 1 ч 20 мин" within a day, else "сброс в пн 10:00" / "сброс завтра в 10:00". */
export function formatResetPhrase(resetsAt: number | null, options: LimitFormatOptions): string | null {
  if (resetsAt == null) return null
  const left = resetsAt - options.now
  if (left <= 0) return options.t("limits.reset.now")
  if (left < DAY) return options.t("limits.reset.in", { duration: formatLimitDuration(left, options.t) })
  const moment = momentParts(resetsAt, options)
  return options.t(`limits.reset.${moment.type}`, moment)
}

/** "5 часов", "Неделя · Opus", "Месяц". */
export function formatWindowName(window: Pick<LimitWindow, "kind" | "minutes" | "scope">, t: Translate): string {
  const minutes = window.minutes ?? 0
  let name: string
  if (window.kind === "week") name = t("limits.window.week")
  else if (window.kind === "month") name = t("limits.window.month")
  else if (window.kind === "day") name = t("limits.window.day")
  else if (minutes > 0 && minutes % 60 === 0) name = t("limits.window.hours", { count: minutes / 60 })
  else if (minutes > 0) name = t("limits.window.minutes", { count: minutes })
  else name = t("limits.window.generic")
  return window.scope ? t("limits.window.scoped", { name, scope: window.scope }) : name
}

export function formatPercent(percent: number): string {
  return `${Math.round(percent)}%`
}

/** "5 часов: 62%, сброс через 1 ч 20 мин"; "Неделя: 35%, сброс в пн 10:00"; "5 часов: исчерпан, сброс …". */
export function formatWindowLine(window: LimitWindow, options: LimitFormatOptions): string {
  const name = formatWindowName(window, options.t)
  const current = window.resetsAt == null || window.resetsAt > options.now
  const reset = current ? formatResetPhrase(window.resetsAt, options) : null
  const value = !current
    ? options.t("limits.window.resetDone")
    : window.exhausted
      ? options.t("limits.window.exhausted")
      : window.usedPercent != null
        ? formatPercent(window.usedPercent)
        : options.t("limits.window.noPercent")
  return reset ? options.t("limits.window.lineWithReset", { name, value, reset }) : options.t("limits.window.line", { name, value })
}

/** "данные от 14:05" / "данные от пн 14:05". */
export function formatFreshness(updatedAt: number, options: LimitFormatOptions): string {
  return options.t("limits.freshness", { moment: formatLimitMoment(updatedAt, options) })
}

export function formatMoney(amount: number, unit: LimitCredits["unit"], locale: Locale): string {
  if (unit === "credits") return new Intl.NumberFormat(intlLocale(locale), { maximumFractionDigits: 2 }).format(amount)
  return new Intl.NumberFormat(intlLocale(locale), { style: "currency", currency: unit === "cny" ? "CNY" : "USD", maximumFractionDigits: 2 }).format(amount)
}

/** "Осталось $12.40 из $20", "Потрачено $3.10", "Без лимита". */
export function formatCredits(credits: LimitCredits, options: Pick<LimitFormatOptions, "t" | "locale">): string {
  const money = (value: number) => formatMoney(value, credits.unit, options.locale)
  if (credits.remaining != null && credits.limit != null) return options.t("limits.credits.leftOf", { left: money(credits.remaining), limit: money(credits.limit) })
  if (credits.remaining != null) return options.t("limits.credits.left", { left: money(credits.remaining) })
  if (credits.used != null) return credits.unlimited ? options.t("limits.credits.spentNoCap", { used: money(credits.used) }) : options.t("limits.credits.spent", { used: money(credits.used) })
  return options.t("limits.credits.unlimited")
}

/** "Лимит Claude исчерпан до 15:40" / "… до пн 10:00" / "Лимит Claude исчерпан". */
export function formatLimitErrorMessage(label: string, resetsAt: number | null, kind: "usage" | "credits", options: LimitFormatOptions): string {
  if (kind === "credits") return options.t("limits.error.credits", { provider: label })
  if (resetsAt != null && resetsAt > options.now) {
    const moment = momentParts(resetsAt, options)
    return options.t(`limits.error.until.${moment.type}`, { ...moment, provider: label })
  }
  return options.t("limits.error.reached", { provider: label })
}

/** Compact token count: 1.2M, 85K. */
export function formatTokens(tokens: number, locale: Locale): string {
  return new Intl.NumberFormat(intlLocale(locale), { notation: "compact", maximumFractionDigits: 1 }).format(tokens)
}
