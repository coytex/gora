/**
 * The parsed transcript of a sub-chat, kept in a size-capped LRU keyed by
 * (sub-chat id, message_revision). A paged read (`getSubChatMessagesPage`,
 * `getSubChatToolPart`) used to read the whole row and `JSON.parse` it on every
 * request: megabytes of work on the server's only JS thread per page. With the
 * cache a page of an unchanged transcript costs a head read (revision) and a
 * slice. Every transcript writer bumps `message_revision`, so a change makes
 * the entry stale on its own.
 */
import type Database from "better-sqlite3"
import { registerMemoryProbe } from "../../server/memory-probes"

export interface ParsedTranscript {
  messages: unknown[]
  revision: number
  /** Stored size in bytes (also the entry's weight in the LRU). */
  bytes: number
}

export const PARSED_TRANSCRIPT_CACHE_BYTES = 64 * 1024 * 1024
/** Parsed JSON takes about this many times the stored text in the heap (objects, hidden classes, strings). */
export const PARSED_HEAP_FACTOR = 5
/** A transcript over the budget is kept alone, this long, so a client paging through it does not parse it again per page. */
export const OVERSIZE_KEEP_MS = 30_000

interface Entry extends ParsedTranscript {
  id: string
}

export interface ParsedTranscriptCacheStats {
  hits: number
  misses: number
  /** Entries currently held. */
  entries: number
  /** Their combined stored size. */
  bytes: number
}

export class ParsedTranscriptCache {
  private readonly entries = new Map<string, Entry>()
  private total = 0
  private hits = 0
  private misses = 0
  private oversize: { entry: Entry; timer: ReturnType<typeof setTimeout> } | null = null

  constructor(private readonly maxBytes: number = PARSED_TRANSCRIPT_CACHE_BYTES) {}

  stats(): ParsedTranscriptCacheStats {
    return { hits: this.hits, misses: this.misses, entries: this.entries.size, bytes: this.total }
  }

  clear(): void {
    this.entries.clear()
    this.total = 0
    this.dropOversize()
  }

  /** Estimated heap held by the parsed transcripts (stored bytes times PARSED_HEAP_FACTOR). */
  heapEstimate(): number {
    return (this.total + (this.oversize?.entry.bytes ?? 0)) * PARSED_HEAP_FACTOR
  }

  private dropOversize(): void {
    if (!this.oversize) return
    clearTimeout(this.oversize.timer)
    this.oversize = null
  }

  /** The parsed transcript of `id` at its current revision; null when the row does not exist. */
  read(sqlite: Database.Database, id: string): ParsedTranscript | null {
    const head = sqlite
      .prepare("SELECT message_revision AS revision, octet_length(messages) AS bytes FROM sub_chats WHERE id = ?")
      .get(id) as { revision: number | null; bytes: number | null } | undefined
    if (!head) {
      this.drop(id)
      return null
    }
    const revision = head.revision ?? 0
    const big = this.oversize?.entry
    if (big && big.id === id && big.revision === revision && big.bytes === (head.bytes ?? 0)) {
      this.hits += 1
      return big
    }
    const cached = this.entries.get(id)
    if (cached && cached.revision === revision && cached.bytes === (head.bytes ?? 0)) {
      this.hits += 1
      // Most recently used goes last.
      this.entries.delete(id)
      this.entries.set(id, cached)
      return cached
    }
    this.misses += 1
    this.drop(id)
    const row = sqlite.prepare("SELECT messages FROM sub_chats WHERE id = ?").get(id) as { messages: string | null } | undefined
    if (!row) return null
    let messages: unknown[] = []
    try {
      const parsed = JSON.parse(row.messages || "[]")
      if (Array.isArray(parsed)) messages = parsed
    } catch {
      messages = []
    }
    const value: Entry = { id, messages, revision, bytes: head.bytes ?? (row.messages?.length ?? 0) }
    // One transcript larger than the whole budget is kept alone and only briefly (never alongside another big one).
    if (value.bytes > this.maxBytes) {
      this.dropOversize()
      const timer = setTimeout(() => { if (this.oversize?.timer === timer) this.oversize = null }, OVERSIZE_KEEP_MS)
      timer.unref?.()
      this.oversize = { entry: value, timer }
    } else {
      this.entries.set(id, value)
      this.total += value.bytes
      while (this.total > this.maxBytes && this.entries.size > 1) {
        const oldest = this.entries.keys().next().value as string
        this.drop(oldest)
      }
    }
    return value
  }

  private drop(id: string): void {
    const entry = this.entries.get(id)
    if (!entry) return
    this.entries.delete(id)
    this.total -= entry.bytes
  }
}

/** The server's cache (one per process). */
export const parsedTranscriptCache = new ParsedTranscriptCache()
registerMemoryProbe("parsed transcript cache (estimated heap)", () => parsedTranscriptCache.heapEstimate(), "bytes")
