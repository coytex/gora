/** The phone's latest location (profile key/value store), for the Today weather. */
import { kv } from "../db/kv"

const LOCATION_KEY = "owner_last_location"
/** Remembers the phone's latest location (from a turn's device context) for the Today weather. */
export function rememberOwnerLocation(location: { lat: number; lon: number; city?: string; region?: string; country?: string } | null | undefined): void {
  if (!location) return
  try {
    const place = [...new Set([location.city, location.region].filter(Boolean))].join(", ") || location.country || null
    kv.setJson(LOCATION_KEY, { lat: location.lat, lon: location.lon, place, at: Date.now() })
  } catch {
    // No database: the weather card simply stays hidden.
  }
}

export function lastOwnerLocation(): { lat: number; lon: number; place: string | null } | null {
  try {
    const parsed = kv.getJson<{ lat: number; lon: number; place: string | null }>(LOCATION_KEY)
    return parsed && typeof parsed.lat === "number" && typeof parsed.lon === "number" ? parsed : null
  } catch {
    return null
  }
}
