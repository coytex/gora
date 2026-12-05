/** Local YYYY-MM-DD helpers for life domains. */

export function toYmd(date: Date = new Date()): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

export function shiftYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split("-").map(Number)
  const date = new Date(y, m - 1, d)
  date.setDate(date.getDate() + deltaDays)
  return toYmd(date)
}

export function monthDay(date: Date): string {
  return `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
}

export function computeStreak(logDates: Set<string>, today: string): number {
  let cursor = today
  if (!logDates.has(cursor)) {
    cursor = shiftYmd(today, -1)
    if (!logDates.has(cursor)) return 0
  }
  let streak = 0
  while (logDates.has(cursor)) {
    streak += 1
    cursor = shiftYmd(cursor, -1)
  }
  return streak
}

export const HABIT_MILESTONES = [1, 3, 7, 14, 30, 60, 90, 180, 365, 730, 1095]
