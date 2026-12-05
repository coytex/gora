/** Address bar helpers of the preview (pure). */

export const DEFAULT_PREVIEW_URL = "http://localhost:3000"
export const PREVIEW_HISTORY_LIMIT = 10

/**
 * Freeform input to a full URL. Accepts "localhost:3000", ":3000", "3000", "/path" (on the current host),
 * "127.0.0.1:8080/path" and full URLs; `current` is the address the path is relative to.
 */
export function normalizeAddress(input: string, current: string = DEFAULT_PREVIEW_URL): string {
  const value = input.trim()
  if (!value) return current || DEFAULT_PREVIEW_URL
  if (/^https?:\/\//i.test(value)) return value
  if (/^:?\d+$/.test(value)) return `http://localhost:${value.replace(":", "")}`
  if (value.startsWith("/")) {
    try {
      return new URL(value, current).toString()
    } catch {
      return `${DEFAULT_PREVIEW_URL}${value}`
    }
  }
  return `http://${value}`
}

/** Short label for the address bar and errors: "localhost:3000/path". */
export function prettyAddress(url: string): string {
  try {
    const u = new URL(url)
    return `${u.host}${u.pathname === "/" ? "" : u.pathname}${u.search}`
  } catch {
    return url
  }
}

/** Newest first, no duplicates, at most ten. */
export function pushHistory(history: readonly string[], url: string): string[] {
  return [url, ...history.filter((entry) => entry !== url)].slice(0, PREVIEW_HISTORY_LIMIT)
}

/**
 * The address shortened from the middle so that it fits `maxWidth` (`measure` gives the width of a text): the start
 * says where it is, the end keeps the port and the page, which is what tells addresses apart. A cut at the right edge
 * turned «localhost:5371» into «localhos…».
 */
export function fitMiddle(text: string, maxWidth: number, measure: (text: string) => number): string {
  if (maxWidth <= 0 || measure(text) <= maxWidth) return text
  const ellipsis = "…"
  let low = 1
  let high = text.length - 1
  let best = ellipsis
  while (low <= high) {
    const kept = Math.floor((low + high) / 2)
    const head = Math.max(1, Math.floor(kept * 0.4))
    const candidate = `${text.slice(0, head)}${ellipsis}${text.slice(text.length - (kept - head))}`
    if (measure(candidate) <= maxWidth) {
      best = candidate
      low = kept + 1
    } else {
      high = kept - 1
    }
  }
  return best
}
