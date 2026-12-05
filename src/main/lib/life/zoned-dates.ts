/** Calendar-day helpers in the owner's time zone (the DB stores UTC instants). */

let zoneProvider: (() => string | null) | null = null

/** The turn context registers where the owner's zone comes from (phone zone, reminders). */
export function setOwnerZoneProvider(provider: (() => string | null) | null): void {
  zoneProvider = provider
}

/** The owner's zone for searches and daily pages; the runtime zone only when nothing better is known. */
export function searchTimeZone(explicit?: string | null): string {
  if (explicit) return explicit
  let zone: string | null = null
  try { zone = zoneProvider?.() ?? null } catch { zone = null }
  return zone || process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
}

/** Offset (ms) of `zone` from UTC at `atMs`. */
export function zoneOffsetMs(zone: string, atMs: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(atMs))
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value)
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"))
  return asUtc - Math.floor(atMs / 1000) * 1000
}

/** [start, end] in ms of a calendar day in `zone`. */
export function dayBounds(date: string, zone: string): { startMs: number; endMs: number } {
  const [y, m, d] = date.split("-").map(Number)
  const midnightUtc = Date.UTC(y!, m! - 1, d!)
  const start = midnightUtc - zoneOffsetMs(zone, midnightUtc - zoneOffsetMs(zone, midnightUtc))
  const nextUtc = Date.UTC(y!, m! - 1, d! + 1)
  const next = nextUtc - zoneOffsetMs(zone, nextUtc - zoneOffsetMs(zone, nextUtc))
  return { startMs: start, endMs: next - 1 }
}

/** The calendar date (YYYY-MM-DD) of `atMs` in `zone`. */
export function ymdInZone(atMs: number, zone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(atMs))
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ""
  return `${get("year")}-${get("month")}-${get("day")}`
}

export function shiftYmd(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number)
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10)
}

export const isYmd = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
