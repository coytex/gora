/**
 * Due dates shared by the board cards and the calendar. A board task's due
 * date is one timestamp; 00:00 local means "that day, no time".
 */

import { currentIntlLocale, translate } from "../../lib/i18n"

export type DueValue = Date | string | number | null | undefined

/** done | overdue | today | soon (next two days) | later */
export type DueTone = "done" | "overdue" | "today" | "soon" | "later"

export function toDueDate(value: DueValue): Date | null {
  if (value == null || value === "") return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

export function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

export function hasTimeOfDay(date: Date): boolean {
  return date.getHours() !== 0 || date.getMinutes() !== 0
}

/** Whole calendar days from `from` to `to` (DST-safe, ignores time of day). */
export function dayDelta(from: Date, to: Date): number {
  const a = startOfLocalDay(from)
  const b = startOfLocalDay(to)
  return Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86_400_000)
}

/** The same wall-clock time `days` calendar days later (DST-safe). */
export function shiftDays(date: Date, days: number): Date {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next
}

/** `date`'s time of day on `day`. */
export function moveToDay(date: Date, day: Date): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), date.getHours(), date.getMinutes(), date.getSeconds(), date.getMilliseconds())
}

function pad2(value: number): string {
  return String(value).padStart(2, "0")
}

export function formatClock(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/** «Сегодня, 14:00», «Завтра», «Вчера», «12 нояб.», «3 янв. 2027». */
export function dueLabel(value: DueValue, now: Date = new Date()): string | null {
  const date = toDueDate(value)
  if (!date) return null
  const delta = dayDelta(now, date)
  let day: string
  if (delta === 0) day = translate("common.today")
  else if (delta === 1) day = translate("common.tomorrow")
  else if (delta === -1) day = translate("common.yesterday")
  else {
    day = date.toLocaleDateString(currentIntlLocale(), {
      day: "numeric",
      month: "short",
      ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
    }).replace(/\s*г\.$/, "") // i18n-ignore: strips the Russian year suffix from Intl output
  }
  return hasTimeOfDay(date) ? `${day}, ${formatClock(date)}` : day
}

export function dueTone(value: DueValue, completed: boolean | number, now: Date = new Date()): DueTone | null {
  const date = toDueDate(value)
  if (!date) return null
  if (completed) return "done"
  const overdue = hasTimeOfDay(date)
    ? date.getTime() < now.getTime()
    : dayDelta(now, date) < 0
  if (overdue) return "overdue"
  const delta = dayDelta(now, date)
  if (delta === 0) return "today"
  if (delta <= 2) return "soon"
  return "later"
}
