/**
 * Compact views of stored transcripts (contract C1): a page for a client that
 * cannot afford the whole transcript (Gora Mobile), and one tool part with
 * its output capped. Pure functions over parsed messages; nothing here reads
 * the database.
 *
 * Marker: `{ "__goraTruncated": true, "bytes": <original JSON bytes>, "head": "<first 2000 chars>" }`.
 */

export const TOOL_FIELD_LIMIT_BYTES = 4096
export const MARKER_HEAD_CHARS = 2000
export const TEXT_PART_LIMIT_BYTES = 64 * 1024
export const DEFAULT_COMPACT_PAGE_BYTES = 524_288
export const TOOL_PART_FIELD_CAP_BYTES = 262_144

export interface TruncationMarker {
  __goraTruncated: true
  bytes: number
  head?: string
  /**
   * What was replaced when it is not obvious from where the marker sits: `part` (a whole part), `metadata`,
   * `extra:<key>` (another top-level key of the message), `parts-tail` (parts dropped from the end of the message;
   * `from` is the index of the first one), `message` (the whole message). `getSubChatToolPart` reads it in slices.
   */
  field?: string
  from?: number
}

/** Room a page keeps for the response around `messages` (start, total, hasMore, nextBefore, revision). */
export const PAGE_ENVELOPE_BYTES = 256

const TOOL_FIELDS = ["input", "output", "result"] as const

type AnyRecord = Record<string, unknown>

function isRecord(value: unknown): value is AnyRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function isToolPartType(type: unknown): boolean {
  return typeof type === "string" && (type.startsWith("tool-") || type === "dynamic-tool")
}

export function jsonText(value: unknown): string {
  try {
    return JSON.stringify(value) ?? ""
  } catch {
    return ""
  }
}

export function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8")
}

/** The text form of a value: a string as it is, anything else as JSON. */
export function textForm(value: unknown, json: string): string {
  return typeof value === "string" ? value : json
}

/** Cut to at most `bytes` UTF-8 bytes without splitting a character. */
export function cutUtf8(text: string, bytes: number): string {
  if (text.length * 3 <= bytes) return text
  const buffer = Buffer.from(text, "utf8")
  if (buffer.length <= bytes) return text
  let end = bytes
  // Step back over continuation bytes so the cut lands on a character boundary.
  while (end > 0 && (buffer[end]! & 0xc0) === 0x80) end -= 1
  return buffer.subarray(0, end).toString("utf8")
}

export function marker(bytes: number, head?: string, extra?: { field?: string; from?: number }): TruncationMarker {
  const base: TruncationMarker = head === undefined ? { __goraTruncated: true, bytes } : { __goraTruncated: true, bytes, head }
  return extra ? { ...base, ...(extra.field !== undefined ? { field: extra.field } : {}), ...(extra.from !== undefined ? { from: extra.from } : {}) } : base
}

/**
 * How hard to cut. `tight` is for a single message that alone would pass the page budget: markers carry no `head`,
 * tool fields over 256 bytes are replaced and long text is cut to 8 KiB.
 */
interface Limits {
  toolField: number
  text: number
  head: number
  /** What is left of one part after its known heavy fields were replaced: anything bigger becomes a stub (unknown part types, big metadata inside a part). */
  part: number
  /** `metadata` and every other top-level key of a message besides `id`, `role` and `parts`. */
  extra: number
}
const NORMAL_LIMITS: Limits = { toolField: TOOL_FIELD_LIMIT_BYTES, text: TEXT_PART_LIMIT_BYTES, head: MARKER_HEAD_CHARS, part: 96 * 1024, extra: 16 * 1024 }
export const TIGHT_LIMITS: Limits = { toolField: 256, text: 8 * 1024, head: 0, part: 4 * 1024, extra: 2 * 1024 }

function headOf(text: string, limits: Limits): string | undefined {
  return limits.head > 0 ? text.slice(0, limits.head) : undefined
}

function compactToolPart(part: AnyRecord, limits: Limits): AnyRecord {
  let next: AnyRecord | null = null
  for (const field of TOOL_FIELDS) {
    const value = part[field]
    if (value === undefined || value === null) continue
    // A string shorter than the limit cannot be over it once quoted by much; skip the stringify.
    if (typeof value === "string" && value.length * 6 <= limits.toolField - 2) continue
    const json = jsonText(value)
    const bytes = utf8Bytes(json)
    if (bytes <= limits.toolField) continue
    next ??= { ...part }
    next[field] = marker(bytes, headOf(textForm(value, json), limits))
  }
  return next ?? part
}

function compactTextPart(part: AnyRecord, field: "text" | "content", limits: Limits): AnyRecord {
  const text = part[field]
  if (typeof text !== "string" || text.length * 3 <= limits.text) return part
  const bytes = utf8Bytes(text)
  if (bytes <= limits.text) return part
  return {
    ...part,
    [field]: cutUtf8(text, limits.text),
    goraTruncated: marker(bytes, headOf(text, limits)),
  }
}

function compactImagePart(part: AnyRecord): AnyRecord {
  const data = part.data
  if (!isRecord(data) || typeof data.base64Data !== "string") return part
  // `bytes` is the payload's size in the stored JSON (base64 characters).
  return { ...part, data: { ...data, base64Data: marker(data.base64Data.length) } }
}

function compactFilePart(part: AnyRecord, limits: Limits): AnyRecord {
  const url = part.url
  if (typeof url !== "string" || !url.startsWith("data:") || url.length <= limits.text) return part
  return { ...part, url: "", goraTruncated: marker(url.length) }
}

/** Small scalar fields a stub keeps so a client can still tell what the part was. */
const STUB_KEYS = ["type", "id", "toolCallId", "toolName", "state"] as const

/**
 * A part that is still over `limits.part` after the type-specific compaction (an unknown part type, a huge
 * `providerMetadata`, `errorText`, a thousand-element array): its identifying scalars and a marker with its size.
 * `getSubChatToolPart` (`field: "part"`) reads the original in slices.
 */
function stubIfOversize(part: unknown, limits: Limits): unknown {
  if (!isRecord(part)) return part
  const bytes = utf8Bytes(jsonText(part))
  if (bytes <= limits.part) return part
  const stub: AnyRecord = {}
  for (const key of STUB_KEYS) {
    const value = part[key]
    if (typeof value === "string" && value.length <= 200) stub[key] = value
  }
  if (typeof stub.type !== "string") stub.type = typeof part.type === "string" ? part.type.slice(0, 200) : "unknown"
  stub.goraTruncated = marker(bytes, undefined, { field: "part" })
  return stub
}

export function compactPart(part: unknown, limits: Limits = NORMAL_LIMITS): unknown {
  if (!isRecord(part)) return part
  const type = part.type
  let compacted: unknown
  if (isToolPartType(type)) compacted = compactToolPart(part, limits)
  else if (type === "text" || type === "reasoning") compacted = compactTextPart(part, "text", limits)
  else if (type === "file-content") compacted = compactTextPart(part, "content", limits)
  else if (type === "data-image") compacted = compactImagePart(part)
  else if (type === "file") compacted = compactFilePart(part, limits)
  else compacted = part
  // Quick exit: a part whose known payload fields are small and which has few keys cannot be oversize by much;
  // everything else is measured once.
  return stubIfOversize(compacted, limits)
}

/** `metadata` and any other top-level key held to `limits.extra`: scalars survive, bigger values are replaced by one marker. */
function compactMessageExtras(message: AnyRecord, limits: Limits): AnyRecord {
  let next: AnyRecord | null = null
  for (const key of Object.keys(message)) {
    if (key === "id" || key === "role" || key === "parts") continue
    const value = message[key]
    if (value === undefined || value === null || typeof value === "boolean" || typeof value === "number") continue
    const bytes = utf8Bytes(jsonText(value))
    if (bytes <= limits.extra) continue
    next ??= { ...message }
    if (key === "metadata" && isRecord(value)) {
      const kept: AnyRecord = {}
      for (const [k, v] of Object.entries(value)) {
        if (v === null || typeof v === "boolean" || typeof v === "number" || (typeof v === "string" && v.length <= 200)) kept[k] = v
      }
      kept.goraTruncated = marker(bytes, undefined, { field: "metadata" })
      next[key] = kept
    } else {
      next[key] = marker(bytes, undefined, { field: `extra:${key}` })
    }
  }
  return next ?? message
}

/** The message with its heavy fields replaced by markers (the same object when nothing was heavy). */
export function compactMessage<T>(message: T, limits: Limits = NORMAL_LIMITS): T {
  if (!isRecord(message) || !Array.isArray(message.parts)) return message
  const source: unknown[] = message.parts
  let parts: unknown[] | null = null
  source.forEach((part, index) => {
    const compacted = compactPart(part, limits)
    if (compacted === part) return
    parts ??= source.slice()
    parts[index] = compacted
  })
  const withParts = (parts ? { ...message, parts } : message) as AnyRecord
  return compactMessageExtras(withParts, limits) as T
}

/** A string id/role that cannot blow up a stub. */
function shortString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value.slice(0, 120) : fallback
}

/**
 * Last resort for ONE message that is over `budget` bytes after both compaction passes (thousands of parts, or
 * structure no pass knows): its leading parts that fit, then one empty `text` part with a `parts-tail` marker
 * (`from` = index of the first dropped part); when even that does not fit, a stub with `message` marker.
 */
export function fitMessage<T>(message: T, budget: number, original?: unknown): T {
  if (!isRecord(message)) return message
  if (utf8Bytes(jsonText(message)) <= budget) return message
  const total = isRecord(original) && typeof original.__bytes === "number" ? original.__bytes : utf8Bytes(jsonText(original ?? message))
  const parts = Array.isArray(message.parts) ? message.parts : []
  const head = { id: shortString(message.id, ""), role: shortString(message.role, "assistant") }
  const tail = (from: number, dropped: number) => ({ type: "text", text: "", goraTruncated: marker(dropped, undefined, { field: "parts-tail", from }) })
  // Fewest parts first would lose the start of the answer; keep the longest prefix that fits.
  let keep = parts.length
  const build = (count: number) => ({ ...head, parts: [...parts.slice(0, count), tail(count, total)], ...(isRecord(message.metadata) ? { metadata: message.metadata } : {}) })
  // Binary search on the count: sizes grow with it.
  let lo = 0
  let hi = parts.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (utf8Bytes(jsonText(build(mid))) <= budget) lo = mid
    else hi = mid - 1
  }
  keep = lo
  const candidate = build(keep)
  if (utf8Bytes(jsonText(candidate)) <= budget) return candidate as T
  const stub = { ...head, parts: [{ type: "text", text: "", goraTruncated: marker(total, undefined, { field: "message" }) }] }
  return stub as T
}

export interface CompactPage {
  messages: unknown[]
  start: number
  total: number
  hasMore: boolean
  nextBefore: number
}

/**
 * The page of `all` ending just before index `before`, newest first until the
 * serialized size would pass `maxBytes`, at most `limit` messages, every
 * message compacted. A page holds at least one message; when that one message
 * is over `maxBytes` after the normal compaction it is compacted again with
 * `TIGHT_LIMITS` (markers without `head`, 8 KiB of text), so the page stays
 * under `maxBytes` unless the message's bare structure alone is bigger.
 */
export function compactPage(
  all: readonly unknown[],
  input: { before?: number; limit: number; maxBytes?: number },
): CompactPage {
  const total = all.length
  const end = Math.min(Math.max(input.before ?? total, 0), total)
  const floor = Math.max(0, end - input.limit)
  // The page, envelope included, must stay under `maxBytes`: the messages get `maxBytes` less the envelope.
  const requested = Math.max(1, input.maxBytes ?? DEFAULT_COMPACT_PAGE_BYTES)
  const maxBytes = requested > 2 * PAGE_ENVELOPE_BYTES ? requested - PAGE_ENVELOPE_BYTES : requested
  const picked: unknown[] = []
  let size = 2
  let start = end
  while (start > floor) {
    let compacted = compactMessage(all[start - 1])
    let bytes = utf8Bytes(jsonText(compacted)) + 1
    if (picked.length === 0 && size + bytes > maxBytes) {
      compacted = compactMessage(all[start - 1], TIGHT_LIMITS)
      bytes = utf8Bytes(jsonText(compacted)) + 1
      // Still over: drop parts from its end, or replace it by a stub (any message, up to tens of MB, ends up under the budget).
      if (size + bytes > maxBytes) {
        compacted = fitMessage(compacted, maxBytes - size - 1, all[start - 1])
        bytes = utf8Bytes(jsonText(compacted)) + 1
      }
    }
    if (picked.length > 0 && size + bytes > maxBytes) break
    picked.push(compacted)
    size += bytes
    start -= 1
    if (size >= maxBytes) break
  }
  picked.reverse()
  return { messages: picked, start, total, hasMore: start > 0, nextBefore: start }
}

/** One message compacted ahead of time, so any page of a row of giant messages is assembled without touching the row again. */
export interface PrecompactedMessage {
  normal: unknown
  normalBytes: number
  tight: unknown
  tightBytes: number
  /** About the JSON size of the original message (the `bytes` a whole-message stub reports): the compact form plus what its markers cut. */
  originalBytes: number
}

const MARKER_BYTES = /"__goraTruncated":true,"bytes":(\d+)/g
function estimateOriginalBytes(compactJson: string): number {
  let total = compactJson.length
  for (const match of compactJson.matchAll(MARKER_BYTES)) total += Number(match[1])
  return total
}

export function precompactMessages(all: readonly unknown[]): PrecompactedMessage[] {
  return all.map((message) => {
    const normal = compactMessage(message)
    const tight = compactMessage(message, TIGHT_LIMITS)
    const normalJson = jsonText(normal)
    return { normal, normalBytes: utf8Bytes(normalJson) + 1, tight, tightBytes: utf8Bytes(jsonText(tight)) + 1, originalBytes: estimateOriginalBytes(normalJson) }
  })
}

/** What the memo of precompacted messages costs in memory (the compacted forms only). */
export const precompactedWeight = (items: readonly PrecompactedMessage[]): number => items.reduce((sum, item) => sum + item.normalBytes + item.tightBytes, 0)

/** `compactPage` over `precompactMessages(all)`: the same page. */
export function compactPagePrecompacted(items: readonly PrecompactedMessage[], input: { before?: number; limit: number; maxBytes?: number }): CompactPage {
  const total = items.length
  const end = Math.min(Math.max(input.before ?? total, 0), total)
  const floor = Math.max(0, end - input.limit)
  const requested = Math.max(1, input.maxBytes ?? DEFAULT_COMPACT_PAGE_BYTES)
  const maxBytes = requested > 2 * PAGE_ENVELOPE_BYTES ? requested - PAGE_ENVELOPE_BYTES : requested
  const picked: unknown[] = []
  let size = 2
  let start = end
  while (start > floor) {
    const item = items[start - 1]!
    let compacted = item.normal
    let bytes = item.normalBytes
    if (picked.length === 0 && size + bytes > maxBytes) {
      compacted = item.tight
      bytes = item.tightBytes
      if (size + bytes > maxBytes) {
        compacted = fitMessage(compacted, maxBytes - size - 1, { __bytes: item.originalBytes })
        bytes = utf8Bytes(jsonText(compacted)) + 1
      }
    }
    if (picked.length > 0 && size + bytes > maxBytes) break
    picked.push(compacted)
    size += bytes
    start -= 1
    if (size >= maxBytes) break
  }
  picked.reverse()
  return { messages: picked, start, total, hasMore: start > 0, nextBefore: start }
}

export interface BytePage<T = unknown> {
  messages: T[]
  start: number
  total: number
  hasMore: boolean
  nextBefore: number
}

/**
 * The page of `all` ending just before `before`: the newest messages, at most `limit`, until their JSON size
 * would pass `maxBytes`. Messages are NOT altered (the desktop shows them whole). At least one message is always
 * returned, so a single giant message still comes whole. Sizing stops at the first message that does not fit,
 * so the work is bounded by `maxBytes` plus one message.
 */
export function bytePage<T>(all: readonly T[], input: { before?: number; limit: number; maxBytes: number }): BytePage<T> {
  const total = all.length
  const end = Math.min(Math.max(input.before ?? total, 0), total)
  const floor = Math.max(0, end - input.limit)
  const maxBytes = Math.max(1, input.maxBytes)
  let size = 2
  let start = end
  while (start > floor) {
    const bytes = utf8Bytes(jsonText(all[start - 1])) + 1
    if (start < end && size + bytes > maxBytes) break
    size += bytes
    start -= 1
    if (size >= maxBytes) break
  }
  return { messages: all.slice(start, end), start, total, hasMore: start > 0, nextBefore: start }
}

function capText(part: AnyRecord, field: "text" | "content", capBytes: number): { part: AnyRecord; truncated: boolean } {
  const text = part[field]
  if (typeof text !== "string" || text.length * 3 <= capBytes) return { part, truncated: false }
  const bytes = utf8Bytes(text)
  if (bytes <= capBytes) return { part, truncated: false }
  return { part: { ...part, [field]: cutUtf8(text, capBytes), goraTruncated: marker(bytes) }, truncated: true }
}

/** A part that is not a tool call, held to `capBytes`: cut text, or its payload replaced by a marker. */
function capOtherPart(part: AnyRecord, capBytes: number): { part: unknown; truncated: boolean } {
  const type = part.type
  if (type === "text" || type === "reasoning") return capText(part, "text", capBytes)
  if (type === "file-content") return capText(part, "content", capBytes)
  if (type === "data-image") {
    const data = part.data
    if (isRecord(data) && typeof data.base64Data === "string" && data.base64Data.length > capBytes) {
      return { part: { ...part, data: { ...data, base64Data: marker(data.base64Data.length) } }, truncated: true }
    }
    return { part, truncated: false }
  }
  if (type === "file") {
    const url = part.url
    if (typeof url === "string" && url.startsWith("data:") && url.length > capBytes) {
      return { part: { ...part, url: "", goraTruncated: marker(url.length) }, truncated: true }
    }
    return { part, truncated: false }
  }
  // Any other part type: whole or, over the cap, reduced to its type and a marker.
  const json = jsonText(part)
  const bytes = utf8Bytes(json)
  if (bytes <= capBytes) return { part, truncated: false }
  return { part: { type, goraTruncated: marker(bytes, json.slice(0, MARKER_HEAD_CHARS)) }, truncated: true }
}

/**
 * One part held to the cap: a tool part has each of input/output/result cut to `capBytes` of text; any other part
 * type is cut or replaced by a marker when it is over `capBytes`.
 */
export function capToolPart(part: unknown, capBytes = TOOL_PART_FIELD_CAP_BYTES): { part: unknown; truncated: boolean } {
  if (!isRecord(part)) return { part, truncated: false }
  if (!isToolPartType(part.type)) return capOtherPart(part, capBytes)
  let next: AnyRecord | null = null
  let truncated = false
  for (const field of TOOL_FIELDS) {
    const value = part[field]
    if (value === undefined || value === null) continue
    if (typeof value === "string" && value.length * 6 <= capBytes) continue
    const json = jsonText(value)
    if (utf8Bytes(json) <= capBytes) continue
    next ??= { ...part }
    next[field] = cutUtf8(textForm(value, json), capBytes)
    truncated = true
  }
  return { part: next ?? part, truncated }
}

// ── slices of one oversize part, message or key (getSubChatToolPart `field`/`offset`/`length`) ──────────────────

/** What a slice reads: a whole part (its JSON), one tool field, the message's `metadata`, or the whole message (its JSON). */
export type SliceField = "part" | "input" | "output" | "result" | "metadata" | "message"
export const SLICE_FIELDS: readonly SliceField[] = ["part", "input", "output", "result", "metadata", "message"]
export const SLICE_DEFAULT_CHARS = 256 * 1024
export const SLICE_MAX_CHARS = 1024 * 1024

export interface TextSlice {
  text: string
  /** Characters (Unicode code points) before this slice. */
  offset: number
  /** Characters in `text`. */
  length: number
  totalChars: number
  totalBytes: number
  /** Where the next slice starts, null at the end. Valid for the same transcript `revision` only. */
  nextOffset: number | null
}

const SURROGATES = /[\ud800-\udfff]/

/** The code point range [offset, offset + length) of `full` (the unit SQLite's `substr` uses too). */
export function sliceText(full: string, offset: number, length: number): TextSlice {
  const totalBytes = utf8Bytes(full)
  const from = Math.max(0, offset)
  const take = Math.max(1, Math.min(length, SLICE_MAX_CHARS))
  if (!SURROGATES.test(full)) {
    const text = full.slice(from, from + take)
    const end = from + text.length
    return { text, offset: Math.min(from, full.length), length: text.length, totalChars: full.length, totalBytes, nextOffset: end < full.length ? end : null }
  }
  let unit = 0
  let cp = 0
  while (unit < full.length && cp < from) {
    const code = full.charCodeAt(unit)
    unit += code >= 0xd800 && code <= 0xdbff && unit + 1 < full.length ? 2 : 1
    cp += 1
  }
  const startUnit = unit
  let taken = 0
  while (unit < full.length && taken < take) {
    const code = full.charCodeAt(unit)
    unit += code >= 0xd800 && code <= 0xdbff && unit + 1 < full.length ? 2 : 1
    taken += 1
  }
  let totalChars = cp + taken
  for (let i = unit; i < full.length; ) {
    const code = full.charCodeAt(i)
    i += code >= 0xd800 && code <= 0xdbff && i + 1 < full.length ? 2 : 1
    totalChars += 1
  }
  const end = cp + taken
  return { text: full.slice(startUnit, unit), offset: cp, length: taken, totalChars, totalBytes, nextOffset: end < totalChars ? end : null }
}

/** The text a `field` of message[partIndex] reads, from a parsed message; null when it does not exist. */
export function fieldTextOf(message: unknown, partIndex: number | undefined, field: SliceField): string | null {
  if (!isRecord(message)) return null
  if (field === "message") return jsonText(message)
  if (field === "metadata") return message.metadata === undefined ? null : jsonText(message.metadata)
  const part = Array.isArray(message.parts) && partIndex !== undefined ? message.parts[partIndex] : undefined
  if (part === undefined || part === null) return null
  if (field === "part") return jsonText(part)
  if (!isRecord(part)) return null
  const value = part[field]
  if (value === undefined || value === null) return null
  return textForm(value, jsonText(value))
}
