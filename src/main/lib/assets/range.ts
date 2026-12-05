/**
 * HTTP byte-range handling shared by the server's `GET /assets/:id` and the
 * desktop's `gora-asset://` protocol handler (server-runtime slice S15).
 * Single ranges only (RFC 7233 §2.1): `bytes=a-b`, `bytes=a-`, `bytes=-n`.
 * Malformed or multi-range headers are ignored (the whole body is served);
 * a syntactically valid range that nothing satisfies is reported so the
 * caller can answer 416 with `Content-Range: bytes <star>/size`.
 */

export type RangeResult =
  /** No `Range` header: serve the whole body (200). */
  | { kind: "none" }
  /** Serve `start..end` inclusive (206). */
  | { kind: "range"; start: number; end: number }
  /** Valid syntax, nothing satisfiable (416). */
  | { kind: "unsatisfiable" }
  /** Malformed or multi-range: ignore the header and serve the whole body (200). */
  | { kind: "ignored" }

const RANGE_SPEC = /^\s*bytes\s*=\s*(.*)$/i
const RANGE_PART = /^(\d*)\s*-\s*(\d*)$/

export function parseRangeHeader(header: string | string[] | undefined | null, size: number): RangeResult {
  const value = Array.isArray(header) ? header[0] : header
  if (value === undefined || value === null || value === "") return { kind: "none" }
  const spec = RANGE_SPEC.exec(value)
  if (!spec) return { kind: "ignored" }
  const parts = spec[1]!.split(",").map((part) => part.trim())
  if (parts.length !== 1) return { kind: "ignored" }
  const match = RANGE_PART.exec(parts[0]!)
  if (!match) return { kind: "ignored" }
  const [, rawStart, rawEnd] = match
  if (rawStart === "" && rawEnd === "") return { kind: "ignored" }
  if (!Number.isSafeInteger(size) || size <= 0) return { kind: "unsatisfiable" }

  if (rawStart === "") {
    // Suffix range: the last n bytes.
    const suffix = Number(rawEnd)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: "unsatisfiable" }
    const start = Math.max(0, size - suffix)
    return { kind: "range", start, end: size - 1 }
  }

  const start = Number(rawStart)
  if (!Number.isSafeInteger(start) || start >= size) return { kind: "unsatisfiable" }
  if (rawEnd === "") return { kind: "range", start, end: size - 1 }
  const end = Number(rawEnd)
  if (!Number.isSafeInteger(end) || end < start) return { kind: "ignored" }
  return { kind: "range", start, end: Math.min(end, size - 1) }
}

/** `Content-Range: bytes start-end/size`. */
export function contentRangeHeader(start: number, end: number, size: number): string {
  return `bytes ${start}-${end}/${size}`
}

/** `Content-Range: bytes <star>/size` (the unsatisfied form) for a 416 answer. */
export function unsatisfiableRangeHeader(size: number): string {
  return `bytes */${size}`
}

/**
 * Parse a `Content-Range` *request* header of a resumable upload chunk:
 * `bytes <start>-<end>/<total|*>`. Returns null when absent; throws on
 * malformed values so the handler can answer 400.
 */
export function parseContentRangeHeader(
  header: string | string[] | undefined | null,
): { start: number; end: number; total: number | null } | null {
  const value = Array.isArray(header) ? header[0] : header
  if (value === undefined || value === null || value === "") return null
  const match = /^\s*bytes\s+(\d+)\s*-\s*(\d+)\s*\/\s*(\d+|\*)\s*$/i.exec(value)
  if (!match) throw new Error("Malformed Content-Range header")
  const start = Number(match[1])
  const end = Number(match[2])
  const total = match[3] === "*" ? null : Number(match[3])
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) {
    throw new Error("Malformed Content-Range header")
  }
  if (total !== null && (!Number.isSafeInteger(total) || end >= total)) {
    throw new Error("Content-Range end exceeds the declared total")
  }
  return { start, end, total }
}
