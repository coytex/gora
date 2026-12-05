/**
 * Calendar boundaries in the owner's time zone, for «this month» and «today» of the spend figures. A zone that is unknown
 * or invalid falls back to the server's own local time.
 */
function validZone(zone: string | null | undefined): string | null {
  if (!zone) return null
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone })
    return zone
  } catch {
    return null
  }
}

interface Parts { year: number; month: number; day: number }

function partsIn(ms: number, zone: string): Parts & { hour: number; minute: number; second: number } {
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(new Date(ms))
  const get = (type: string) => Number(formatted.find((part) => part.type === type)?.value ?? 0)
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour") % 24, minute: get("minute"), second: get("second") }
}

/** The zone's offset from UTC at that instant (ms; east is positive). */
function offsetMs(ms: number, zone: string): number {
  const p = partsIn(ms, zone)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000
}

/** The instant (ms) of 00:00 on y-m-d in the zone. */
function midnightMs(year: number, month: number, day: number, zone: string): number {
  const wall = Date.UTC(year, month - 1, day)
  let guess = wall - offsetMs(wall, zone)
  // Across a daylight-saving change the first guess can be an hour off: one correction settles it.
  guess = wall - offsetMs(guess, zone)
  return guess
}

export function startOfMonthMs(nowMs: number, zone: string | null | undefined): number {
  const z = validZone(zone)
  if (!z) {
    const at = new Date(nowMs)
    return new Date(at.getFullYear(), at.getMonth(), 1).getTime()
  }
  const p = partsIn(nowMs, z)
  return midnightMs(p.year, p.month, 1, z)
}

export function startOfDayMs(nowMs: number, zone: string | null | undefined): number {
  const z = validZone(zone)
  if (!z) {
    const at = new Date(nowMs)
    return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime()
  }
  const p = partsIn(nowMs, z)
  return midnightMs(p.year, p.month, p.day, z)
}
