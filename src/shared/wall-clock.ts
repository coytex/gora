/**
 * Wall-clock time in an IANA time zone: the core that reminders' recurrence
 * (src/main/lib/reminders/recurrence.ts) and automation schedules
 * (src/shared/automations/schedule.ts) share. Pure, Intl only, so the server
 * and the renderer compute the same instants.
 */
export interface Wall { y: number; mo: number; d: number; h: number; mi: number; s: number }

export function wallIn(ms: number, timeZone: string): Wall {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(new Date(ms))
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value)
  return { y: get("year"), mo: get("month"), d: get("day"), h: get("hour") % 24, mi: get("minute"), s: get("second") }
}

/** UTC ms of a wall-clock time in `timeZone` (DST gaps resolve forward). */
export function fromWall(w: Wall, timeZone: string): number {
  const naive = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s)
  let guess = naive
  for (let i = 0; i < 3; i++) {
    const seen = wallIn(guess, timeZone)
    const delta = naive - Date.UTC(seen.y, seen.mo - 1, seen.d, seen.h, seen.mi, seen.s)
    if (delta === 0) break
    guess += delta
  }
  return guess
}

export const daysInMonth = (y: number, mo: number) => new Date(Date.UTC(y, mo, 0)).getUTCDate()
/** 0 = Sunday … 6 = Saturday. */
export const weekdayOf = (w: Pick<Wall, "y" | "mo" | "d">) => new Date(Date.UTC(w.y, w.mo - 1, w.d)).getUTCDay()
export function addDays(w: Wall, days: number): Wall {
  const t = new Date(Date.UTC(w.y, w.mo - 1, w.d + days))
  return { ...w, y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate() }
}

export function isTimeZone(zone: string | null | undefined): zone is string {
  if (!zone) return false
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return true } catch { return false }
}
