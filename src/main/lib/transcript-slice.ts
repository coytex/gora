/**
 * Paged reads of a HUGE transcript row (`sub_chats.messages`, production rows reach 170 MB) without
 * materialising the whole array in the JS heap.
 *
 * The row is not read into JS and not `JSON.parse`d. SQLite's own JSON functions walk it natively and hand over
 * only the messages of the requested window (`json_each` + a key range, streamed one row at a time with
 * `.iterate()`), or one part / one field slice (`json_extract` + `substr`). Measured on a synthetic 170 MB
 * transcript (dev container): 0.89 s and +472 MB heap for `JSON.parse` versus about 0.23 s
 * and no heap for the newest page. Compaction runs per message as it streams by; only the page being built stays in the heap.
 *
 * Rows up to `SLICE_PARSE_CAP_BYTES` keep using the parsed-transcript cache (parse is cheap there and the cache
 * makes the next page a slice). The routes pick the path with `readTranscriptHead` (`sliceReadsNative`).
 *
 * `ColdReadGate` serialises the native reads (one at a time, yielding to the event loop between them), shares the
 * work of identical in-flight requests, and answers a retryable error instead of letting requests pile up.
 */
import type Database from "better-sqlite3"
import {
  PAGE_ENVELOPE_BYTES,
  compactMessage,
  fitMessage,
  fieldTextOf,
  jsonText,
  marker,
  sliceText,
  TIGHT_LIMITS,
  utf8Bytes,
  capToolPart,
  DEFAULT_COMPACT_PAGE_BYTES,
  type CompactPage,
  type SliceField,
  type TextSlice,
} from "./transcript-compact"

/** A stored transcript above this many bytes is read natively instead of parsed into the heap. */
export const SLICE_PARSE_CAP_BYTES = 32 * 1024 * 1024
/** On the compact path a message above this many bytes is never parsed: it becomes a stub with a `message` marker. */
export const SLICE_HARD_MESSAGE_BYTES = 64 * 1024 * 1024

export interface TranscriptHead {
  revision: number
  bytes: number
}

/** Revision and stored size of a row, without reading the transcript (`octet_length` reads only the record header). */
export function readTranscriptHead(sqlite: Database.Database, id: string): TranscriptHead | null {
  const row = sqlite
    .prepare("SELECT message_revision AS revision, octet_length(messages) AS bytes FROM sub_chats WHERE id = ?")
    .get(id) as { revision: number | null; bytes: number | null } | undefined
  return row ? { revision: row.revision ?? 0, bytes: row.bytes ?? 0 } : null
}

export class TranscriptUnreadableError extends Error {
  constructor(cause: unknown) {
    super(`native JSON read failed: ${cause instanceof Error ? cause.message : String(cause)}`)
    this.name = "TranscriptUnreadableError"
  }
}

// ── message count, remembered per (id, revision, size) ───────────────────────────────────────────────────────

const counts = new Map<string, number>()
const MAX_COUNTS = 256

export function countMessages(sqlite: Database.Database, id: string, head: TranscriptHead): number {
  const key = `${id}\0${head.revision}\0${head.bytes}`
  const known = counts.get(key)
  if (known !== undefined) {
    counts.delete(key)
    counts.set(key, known)
    return known
  }
  let n: number
  try {
    n = (sqlite.prepare("SELECT json_array_length(messages) AS n FROM sub_chats WHERE id = ?").get(id) as { n: number | null } | undefined)?.n ?? 0
  } catch (error) {
    throw new TranscriptUnreadableError(error)
  }
  counts.set(key, n)
  while (counts.size > MAX_COUNTS) counts.delete(counts.keys().next().value as string)
  return n
}

export function clearSliceCaches(): void {
  counts.clear()
}

// ── the window of messages, streamed ─────────────────────────────────────────────────────────────────────

export interface WindowRow {
  index: number
  /** Stored size of the message in bytes. */
  bytes: number
  /** The message's JSON, or null when it is over `hardBytes` (then `id` and `role` say which it was). */
  raw: string | null
  id: string | null
  role: string | null
}

/** Messages [start, end) in order, one row at a time (the transcript itself is never in the heap). */
export function forEachMessage(
  sqlite: Database.Database,
  id: string,
  start: number,
  end: number,
  visit: (row: WindowRow) => void,
  hardBytes: number = Number.MAX_SAFE_INTEGER,
): void {
  if (end <= start) return
  try {
    // One render of each value (every extra reference to `j.value` renders it again: measured 363 ms -> 663 ms on the 170 MB row).
    const statement = sqlite.prepare(
      `SELECT j.key AS idx, j.value AS raw
       FROM sub_chats s, json_each(s.messages) j
       WHERE s.id = @id AND j.key >= @start AND j.key < @end`,
    )
    for (const row of statement.iterate({ id, start, end }) as Iterable<{ idx: number; raw: string | null }>) {
      const raw = row.raw ?? "null"
      const bytes = Buffer.byteLength(raw, "utf8")
      if (bytes > hardBytes) {
        // Never parsed: only its id and role, read off the head of the text (a message starts `{"id":"...","role":"..."`).
        const head = raw.slice(0, 600)
        visit({ index: row.idx, bytes, raw: null, id: /"id":"([^"\\]{1,120})"/.exec(head)?.[1] ?? null, role: /"role":"([a-z]{1,20})"/.exec(head)?.[1] ?? null })
      } else {
        visit({ index: row.idx, bytes, raw, id: null, role: null })
      }
    }
  } catch (error) {
    if (error instanceof TranscriptUnreadableError) throw error
    throw new TranscriptUnreadableError(error)
  }
}

function parseMessage(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/** The stub of a message too big to parse (or not parseable): same id and role, one empty text part with a marker. */
function messageStub(row: WindowRow): unknown {
  return {
    id: (row.id ?? `message-${row.index}`).slice(0, 120),
    role: (row.role ?? "assistant").slice(0, 40),
    parts: [{ type: "text", text: "", goraTruncated: marker(row.bytes, undefined, { field: "message" }) }],
  }
}

// ── pages ───────────────────────────────────────────────────────────────────────────────────────────────

export interface PageInput {
  before?: number
  limit: number
  maxBytes?: number
}

function windowOf(sqlite: Database.Database, id: string, head: TranscriptHead, input: PageInput) {
  const total = countMessages(sqlite, id, head)
  const end = Math.min(Math.max(input.before ?? total, 0), total)
  const floor = Math.max(0, end - input.limit)
  return { total, end, floor }
}

/**
 * The same page `compactPage` builds from the parsed array, built while the window streams by: the newest messages
 * that fit the budget survive in a queue, older ones are dropped as newer ones arrive.
 */
export function compactPageNative(sqlite: Database.Database, id: string, head: TranscriptHead, input: PageInput, hardBytes: number = SLICE_HARD_MESSAGE_BYTES): CompactPage {
  const { total, end, floor } = windowOf(sqlite, id, head, input)
  const requested = Math.max(1, input.maxBytes ?? DEFAULT_COMPACT_PAGE_BYTES)
  const budget = requested > 2 * PAGE_ENVELOPE_BYTES ? requested - PAGE_ENVELOPE_BYTES : requested
  const queue: Array<{ index: number; message: unknown; bytes: number }> = []
  let size = 2
  forEachMessage(sqlite, id, floor, end, (row) => {
    const message = row.raw === null ? null : parseMessage(row.raw)
    const whole = message ?? undefined
    let compacted = message === null ? messageStub(row) : compactMessage(message)
    let bytes = utf8Bytes(jsonText(compacted)) + 1
    // The newest message of the window always belongs to the page (compactPage): when it alone is over the budget it
    // gets the tighter pass, then parts dropped / a stub, before the older ones are weighed against it.
    if (row.index === end - 1 && 2 + bytes > budget) {
      if (message !== null) {
        compacted = compactMessage(message, TIGHT_LIMITS)
        bytes = utf8Bytes(jsonText(compacted)) + 1
      }
      if (2 + bytes > budget) {
        compacted = fitMessage(compacted, budget - 3, whole)
        bytes = utf8Bytes(jsonText(compacted)) + 1
      }
    }
    queue.push({ index: row.index, message: compacted, bytes })
    size += bytes
    while (queue.length > 1 && size > budget) size -= queue.shift()!.bytes
  }, hardBytes)
  const start = queue.length ? queue[0]!.index : end
  return { messages: queue.map((entry) => entry.message), start, total, hasMore: start > 0, nextBefore: start }
}

/** `bytePage` over the window: whole messages, newest first up to about `maxBytes` (at least one), parsed only when kept. */
export function bytePageNative(sqlite: Database.Database, id: string, head: TranscriptHead, input: Required<Pick<PageInput, "limit" | "maxBytes">> & Pick<PageInput, "before">) {
  const { total, end, floor } = windowOf(sqlite, id, head, input)
  const maxBytes = Math.max(1, input.maxBytes)
  const queue: Array<{ index: number; raw: string; bytes: number }> = []
  let size = 2
  forEachMessage(sqlite, id, floor, end, (row) => {
    const bytes = row.bytes + 1
    queue.push({ index: row.index, raw: row.raw ?? "null", bytes })
    size += bytes
    while (queue.length > 1 && size > maxBytes) size -= queue.shift()!.bytes
  })
  const start = queue.length ? queue[0]!.index : end
  return { messages: queue.map((entry) => JSON.parse(entry.raw) as unknown), start, total, hasMore: start > 0, nextBefore: start }
}

/** The plain page: messages [end - limit, end), whole. */
export function plainPageNative(sqlite: Database.Database, id: string, head: TranscriptHead, input: { before?: number; limit: number }) {
  const { total, end, floor } = windowOf(sqlite, id, head, input)
  const messages: unknown[] = []
  forEachMessage(sqlite, id, floor, end, (row) => { messages.push(JSON.parse(row.raw ?? "null")) })
  return { messages, start: floor, total, hasMore: floor > 0, nextBefore: floor }
}

// ── one part, or a slice of a field ──────────────────────────────────────────────────────────────────────

/** `capToolPart` of message[messageIndex].parts[partIndex] without parsing the transcript; undefined when it does not exist. */
export function toolPartNative(sqlite: Database.Database, id: string, messageIndex: number, partIndex: number): { part: unknown; truncated: boolean } | undefined {
  let row: { n: number | null; raw: string | null; type: string | null } | undefined
  try {
    row = sqlite
      .prepare(
        `WITH p AS MATERIALIZED (SELECT json_extract(messages, @path) AS v FROM sub_chats WHERE id = @id)
         SELECT octet_length(v) AS n, CASE WHEN octet_length(v) > @hard THEN NULL ELSE v END AS raw,
                CASE WHEN octet_length(v) > @hard THEN json_extract(v, '$.type') END AS type
         FROM p`,
      )
      .get({ id, path: `$[${messageIndex}].parts[${partIndex}]`, hard: SLICE_HARD_MESSAGE_BYTES }) as typeof row
  } catch (error) {
    throw new TranscriptUnreadableError(error)
  }
  if (!row || row.n === null) return undefined
  if (row.raw === null) return { part: { type: row.type ?? "unknown", goraTruncated: marker(row.n, undefined, { field: "part" }) }, truncated: true }
  const part = parseMessage(row.raw)
  return part === null ? undefined : capToolPart(part)
}

/** A slice of one field of a part / message, natively; null when it does not exist. Offsets count Unicode code points. */
export function fieldSliceNative(
  sqlite: Database.Database,
  id: string,
  input: { messageIndex: number; partIndex?: number; field: SliceField; offset: number; length: number },
): TextSlice | null {
  const base = `$[${input.messageIndex}]`
  const path =
    input.field === "message" ? base
    : input.field === "metadata" ? `${base}.metadata`
    : input.partIndex === undefined ? null
    : input.field === "part" ? `${base}.parts[${input.partIndex}]`
    : `${base}.parts[${input.partIndex}].${input.field}`
  if (path === null) return null
  try {
    const row = sqlite
      .prepare(
        `WITH v AS MATERIALIZED (SELECT json_extract(messages, @path) AS x FROM sub_chats WHERE id = @id)
         SELECT x IS NULL AS missing, length(CAST(x AS TEXT)) AS chars, octet_length(CAST(x AS TEXT)) AS bytes,
                substr(CAST(x AS TEXT), @from, @take) AS text
         FROM v`,
      )
      .get({ id, path, from: Math.max(0, input.offset) + 1, take: Math.max(1, input.length) }) as { missing: number; chars: number | null; bytes: number | null; text: string | null } | undefined
    if (!row || row.missing || row.chars === null) return null
    const offset = Math.min(Math.max(0, input.offset), row.chars)
    const text = row.text ?? ""
    const length = [...text].length
    const end = offset + length
    return { text, offset, length, totalChars: row.chars, totalBytes: row.bytes ?? 0, nextOffset: end < row.chars ? end : null }
  } catch (error) {
    throw new TranscriptUnreadableError(error)
  }
}

/** The same slice from a parsed message (rows under the parse cap). */
export function fieldSliceParsed(message: unknown, input: { partIndex?: number; field: SliceField; offset: number; length: number }): TextSlice | null {
  const text = fieldTextOf(message, input.partIndex, input.field)
  return text === null ? null : sliceText(text, input.offset, input.length)
}

// ── the gate ────────────────────────────────────────────────────────────────────────────────────────────

export class TranscriptBusyError extends Error {
  constructor() {
    super("transcript reads are queued")
    this.name = "TranscriptBusyError"
  }
}

export interface ColdReadGateOptions {
  /** Waiting requests beyond the one running; a request past this is refused at once. */
  maxQueue?: number
  /** A request that has not started after this long is refused. */
  maxWaitMs?: number
  now?: () => number
  yieldToLoop?: () => Promise<void>
}

/**
 * Native reads of huge rows run one at a time, with the event loop getting a turn between two of them. An identical
 * request that is already queued or running shares its result; when the queue is full, or a request waited too long,
 * `TranscriptBusyError` is thrown (the route answers a retryable error) instead of the request hanging.
 */
export class ColdReadGate {
  private readonly maxQueue: number
  private readonly maxWaitMs: number
  private readonly yieldToLoop: () => Promise<void>
  private running = false
  private readonly queue: Array<{ run: () => void; expire: () => void; timer: ReturnType<typeof setTimeout> }> = []
  private readonly inFlight = new Map<string, Promise<unknown>>()

  constructor(options: ColdReadGateOptions = {}) {
    this.maxQueue = options.maxQueue ?? 6
    this.maxWaitMs = options.maxWaitMs ?? 8_000
    this.yieldToLoop = options.yieldToLoop ?? (() => new Promise<void>((resolve) => setImmediate(resolve)))
  }

  get pending(): number {
    return this.queue.length + (this.running ? 1 : 0)
  }

  run<T>(key: string, task: () => T): Promise<T> {
    const shared = this.inFlight.get(key)
    if (shared) return shared as Promise<T>
    if (this.queue.length >= this.maxQueue) return Promise.reject(new TranscriptBusyError())
    const promise = new Promise<T>((resolve, reject) => {
      const entry = {
        run: () => {
          clearTimeout(entry.timer)
          try { resolve(task()) } catch (error) { reject(error) }
        },
        expire: () => reject(new TranscriptBusyError()),
        timer: setTimeout(() => {
          const index = this.queue.indexOf(entry)
          if (index >= 0) { this.queue.splice(index, 1); entry.expire() }
        }, this.maxWaitMs),
      }
      entry.timer.unref?.()
      this.queue.push(entry)
    }).finally(() => { this.inFlight.delete(key) })
    this.inFlight.set(key, promise)
    void this.pump()
    return promise
  }

  private async pump(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      for (;;) {
        await this.yieldToLoop()
        const next = this.queue.shift()
        if (!next) return
        next.run()
      }
    } finally {
      this.running = false
    }
  }
}

/** Recently built pages of huge rows (small compact pages), so a poll of an unchanged transcript costs nothing. */
export class PageMemo {
  private readonly entries = new Map<string, { value: unknown; bytes: number }>()
  private total = 0
  constructor(private readonly maxBytes: number = 16 * 1024 * 1024) {}

  get<T>(key: string): T | undefined {
    const hit = this.entries.get(key)
    if (!hit) return undefined
    this.entries.delete(key)
    this.entries.set(key, hit)
    return hit.value as T
  }

  set(key: string, value: unknown, bytes: number): void {
    if (bytes > this.maxBytes / 4) return
    const old = this.entries.get(key)
    if (old) this.total -= old.bytes
    this.entries.set(key, { value, bytes })
    this.total += bytes
    while (this.total > this.maxBytes && this.entries.size > 1) {
      const oldest = this.entries.keys().next().value as string
      this.total -= this.entries.get(oldest)!.bytes
      this.entries.delete(oldest)
    }
  }

  clear(): void {
    this.entries.clear()
    this.total = 0
  }
}
