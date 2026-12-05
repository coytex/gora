/**
 * Automation schedules: what the owner picks («По будням в 7:18», «Каждые 4
 * часа», a cron line), when it runs next, and how it reads. Pure: the server
 * schedules with `nextRun`, the renderer previews with the same function.
 *
 * Times are wall-clock in the automation's IANA time zone. A time that does
 * not exist on a spring-forward day runs after the gap (02:30 becomes 03:30);
 * a time that happens twice on a fall-back day runs once.
 */
import type { Translate } from "../i18n"
import { addDays, daysInMonth, fromWall, wallIn, weekdayOf, type Wall } from "../wall-clock"

export type ScheduleSpec =
  | { kind: "daily"; time: string }
  | { kind: "weekdays"; time: string }
  /** `days`: 0 = Sunday … 6 = Saturday. */
  | { kind: "weekly"; time: string; days: number[] }
  /** `day`: 1-31; a month without that day runs on its last day. */
  | { kind: "monthly"; time: string; day: number }
  /**
   * Every N hours on the wall clock, counted from `time` (every 4 h from 08:30: 00:30, 04:30, 08:30…). N divides the
   * day (HOUR_STEPS), so the gap is N hours across midnight too; another N would restart at 00:00 with a shorter gap.
   */
  | { kind: "hours"; every: number; time: string }
  /** Five fields: minute hour day-of-month month day-of-week (`*`, lists, ranges, steps). */
  | { kind: "cron"; cron: string }

/** The «каждые N часов» steps: the ones that divide 24 hours evenly. */
export const HOUR_STEPS = [1, 2, 3, 4, 6, 8, 12] as const

export const SCHEDULE_KINDS = ["daily", "weekdays", "weekly", "monthly", "hours", "cron"] as const
export type ScheduleKind = (typeof SCHEDULE_KINDS)[number]

export class ScheduleError extends Error {
  constructor(readonly code: "time" | "days" | "day" | "every" | "cron") { super(`Invalid schedule: ${code}`); this.name = "ScheduleError" }
}

export function parseTime(value: string): { h: number; mi: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (!m) return null
  const h = Number(m[1]), mi = Number(m[2])
  return h <= 23 && mi <= 59 ? { h, mi } : null
}

// ── cron ──────────────────────────────────────────────────────────────────

export interface CronFields { minutes: number[]; hours: number[]; days: number[]; months: number[]; weekdays: number[]; anyDay: boolean; anyWeekday: boolean }

function cronField(raw: string, min: number, max: number): number[] | null {
  const out = new Set<number>()
  for (const part of raw.split(",")) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part)
    if (!m) return null
    const step = m[2] ? Number(m[2]) : 1
    if (step < 1) return null
    let from = min, to = max
    if (m[1] !== "*") {
      const [a, b] = m[1]!.split("-").map(Number)
      from = a!
      to = b ?? (m[2] ? max : a!)
    }
    if (from < min || to > max || from > to) return null
    for (let v = from; v <= to; v += step) out.add(v)
  }
  return out.size ? [...out].sort((a, b) => a - b) : null
}

/** A five-field cron line, or null when it is not one. Day-of-week 7 is Sunday too. */
export function parseCron(raw: string): CronFields | null {
  const parts = raw.trim().split(/\s+/)
  if (parts.length !== 5) return null
  const minutes = cronField(parts[0]!, 0, 59)
  const hours = cronField(parts[1]!, 0, 23)
  const days = cronField(parts[2]!, 1, 31)
  const months = cronField(parts[3]!, 1, 12)
  const weekdays = cronField(parts[4]!, 0, 7)
  if (!minutes || !hours || !days || !months || !weekdays) return null
  return { minutes, hours, days, months, weekdays: [...new Set(weekdays.map((d) => d % 7))].sort((a, b) => a - b), anyDay: parts[2] === "*", anyWeekday: parts[4] === "*" }
}

// ── validation ────────────────────────────────────────────────────────────

/** The spec with its values normalised; throws ScheduleError naming the bad part. */
export function normalizeSchedule(spec: ScheduleSpec): ScheduleSpec {
  const time = (value: string) => {
    const t = parseTime(value)
    if (!t) throw new ScheduleError("time")
    return `${String(t.h).padStart(2, "0")}:${String(t.mi).padStart(2, "0")}`
  }
  switch (spec.kind) {
    case "daily": return { kind: "daily", time: time(spec.time) }
    case "weekdays": return { kind: "weekdays", time: time(spec.time) }
    case "weekly": {
      const days = [...new Set(spec.days)].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort((a, b) => a - b)
      if (!days.length) throw new ScheduleError("days")
      return { kind: "weekly", time: time(spec.time), days }
    }
    case "monthly":
      if (!Number.isInteger(spec.day) || spec.day < 1 || spec.day > 31) throw new ScheduleError("day")
      return { kind: "monthly", time: time(spec.time), day: spec.day }
    case "hours":
      if (!(HOUR_STEPS as readonly number[]).includes(spec.every)) throw new ScheduleError("every")
      return { kind: "hours", every: spec.every, time: time(spec.time) }
    case "cron":
      if (!parseCron(spec.cron)) throw new ScheduleError("cron")
      return { kind: "cron", cron: spec.cron.trim().replace(/\s+/g, " ") }
    default: throw new ScheduleError("time")
  }
}

// ── next run ──────────────────────────────────────────────────────────────

/** Minutes of the day (wall clock) the spec runs at on a day it runs, ascending. */
function minutesOfDay(spec: ScheduleSpec, cron: CronFields | null): number[] {
  if (spec.kind === "cron") return cron!.hours.flatMap((h) => cron!.minutes.map((mi) => h * 60 + mi))
  const t = parseTime(spec.time)!
  if (spec.kind !== "hours") return [t.h * 60 + t.mi]
  const step = spec.every * 60
  const out: number[] = []
  for (let minute = (t.h * 60 + t.mi) % step; minute < 1440; minute += step) out.push(minute)
  return out
}

function runsOn(spec: ScheduleSpec, cron: CronFields | null, day: Wall): boolean {
  const weekday = weekdayOf(day)
  switch (spec.kind) {
    case "daily": case "hours": return true
    case "weekdays": return weekday >= 1 && weekday <= 5
    case "weekly": return spec.days.includes(weekday)
    case "monthly": return day.d === Math.min(spec.day, daysInMonth(day.y, day.mo))
    case "cron": {
      if (!cron!.months.includes(day.mo)) return false
      const dom = cron!.days.includes(day.d), dow = cron!.weekdays.includes(weekday)
      // Classic cron: when both day fields are restricted, either one matches.
      return cron!.anyDay ? dow : cron!.anyWeekday ? dom : dom || dow
    }
  }
}

const HOUR = 3_600_000
const naive = (w: Wall) => Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s)

/**
 * UTC ms of a wall time. `fromWall` settles on the instant when the time exists; in a spring-forward gap it does
 * not, and the answer is the first nearby instant whose wall clock is past the wished time.
 */
function wallToUtc(w: Wall, timeZone: string): number {
  const guess = fromWall(w, timeZone)
  const wished = naive(w)
  const around = [guess, guess - HOUR, guess + HOUR]
  const exact = around.find((at) => naive(wallIn(at, timeZone)) === wished)
  if (exact !== undefined) return exact
  const later = around.filter((at) => naive(wallIn(at, timeZone)) > wished).sort((a, b) => a - b)
  return later[0] ?? guess
}

/** The first run strictly after `after` (UTC ms), or null for a spec that never runs (cron for 31 February). */
export function nextRun(input: ScheduleSpec, timeZone: string, after: number): number | null {
  const spec = normalizeSchedule(input)
  const cron = spec.kind === "cron" ? parseCron(spec.cron) : null
  const minutes = minutesOfDay(spec, cron)
  // Start a day early: a gap time pushed forward can land on the next wall day.
  let day = addDays(wallIn(after, timeZone), -1)
  for (let i = 0; i < 366 * 5; i++) {
    if (runsOn(spec, cron, day)) {
      for (const minute of minutes) {
        const at = wallToUtc({ ...day, h: Math.floor(minute / 60), mi: minute % 60, s: 0 }, timeZone)
        if (at > after) return at
      }
    }
    day = addDays(day, 1)
  }
  return null
}

/** The next `count` runs after `after`. */
export function upcomingRuns(spec: ScheduleSpec, timeZone: string, after: number, count: number): number[] {
  const out: number[] = []
  let cursor = after
  while (out.length < count) {
    const next = nextRun(spec, timeZone, cursor)
    if (next === null) break
    out.push(next)
    cursor = next
  }
  return out
}

// ── wording ───────────────────────────────────────────────────────────────

const WEEKDAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const
/** Monday first, as the owner reads a week. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const

/** «7:18»: hours without a leading zero, as in the schedule lines. */
export function shortTime(value: string): string {
  const t = parseTime(value)
  return t ? `${t.h}:${String(t.mi).padStart(2, "0")}` : value
}

/** «По будням в 7:18», «Еженедельно: пн, в 9:00», «Ежемесячно: 5-го, в 10:00», «Каждые 4 часа». */
export function describeSchedule(spec: ScheduleSpec, t: Translate): string {
  switch (spec.kind) {
    case "daily": return t("automations.schedule.daily", { time: shortTime(spec.time) })
    case "weekdays": return t("automations.schedule.weekdays", { time: shortTime(spec.time) })
    case "weekly": {
      const days = WEEK_ORDER.filter((d) => spec.days.includes(d)).map((d) => t(`automations.weekdayShort.${WEEKDAY_KEYS[d]}`)).join(", ")
      return t("automations.schedule.weekly", { days, time: shortTime(spec.time) })
    }
    case "monthly": return t("automations.schedule.monthly", { day: spec.day, time: shortTime(spec.time) })
    case "hours": return t("automations.schedule.hours", { count: spec.every })
    case "cron": return t("automations.schedule.cron", { cron: spec.cron })
  }
}
