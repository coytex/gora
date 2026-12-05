/**
 * The on-disk half of "a chat opens at once": the last transcript of each sub-chat (and the small chat row around
 * it) kept in the renderer's own IndexedDB, so opening a chat after a restart shows its messages in milliseconds
 * instead of waiting for megabytes over a 0.4 MB/s link.
 *
 * Where it lives: IndexedDB database `gora-transcripts:<profile key>` inside the app's own Chromium profile on this
 * computer (~/Library/Application Support/Gora/IndexedDB on a Mac). Nothing is written anywhere else, nothing is sent
 * anywhere. It holds only what this profile's server already showed this user. It is cleared on sign-out, when the
 * server is disconnected or removed, and when the profile changes (see `transcript-lifecycle.ts`).
 *
 * This file is the storage logic with no browser API in it: a backend interface (IndexedDB in the app, a Map in
 * tests), a total size cap with least-recently-used eviction, and the per-entry cap above which only the last
 * messages are kept (the rest loads when the user scrolls up).
 */

/** Everything the cache may hold, in bytes of stored text. */
export const TRANSCRIPT_CACHE_MAX_BYTES = 300 * 1024 * 1024
/** A transcript larger than this is stored as its last messages only. */
export const TRANSCRIPT_ENTRY_MAX_BYTES = 6 * 1024 * 1024
/** How many trailing messages a capped entry keeps (before shrinking further to fit). */
export const TRANSCRIPT_TAIL_MESSAGES = 40
/** Chat rows are small, but never unbounded. */
export const META_ENTRY_MAX_BYTES = 512 * 1024

/** How often a write re-reads the stored index to see other windows' writes. */
const RESYNC_MS = 30_000

export type RecordKind = "transcript" | "meta"

/** A stored transcript: the JSON array text of `messages[start..total)` of one sub-chat at one revision. */
export interface TranscriptRecord {
  kind: "transcript"
  subChatId: string
  chatId: string
  revision: number
  /** Index of the first stored message in the full transcript (0 for a complete copy). */
  start: number
  /** Messages in the full transcript when it was stored. */
  total: number
  /** JSON array text, exactly as the server sent it (or the kept tail, re-serialised). */
  text: string
  bytes: number
  savedAt: number
}

/** A stored chat row (superjson text: it carries Dates). */
export interface MetaRecord {
  kind: "meta"
  chatId: string
  text: string
  bytes: number
  savedAt: number
}

export type CacheRecord = TranscriptRecord | MetaRecord

export interface IndexRow {
  key: string
  bytes: number
  lastUsed: number
}

/** What the cache needs from a store: records by key, plus a small index it can read without the payloads. */
export interface CacheBackend {
  readIndex(): Promise<IndexRow[]>
  read(key: string): Promise<CacheRecord | null>
  write(key: string, record: CacheRecord, row: IndexRow): Promise<void>
  touch(row: IndexRow): Promise<void>
  remove(keys: string[]): Promise<void>
  clear(): Promise<void>
  /** Release the connection (before the database is deleted, when another window upgrades or deletes it). */
  close?(): void
}

export const recordKey = (kind: RecordKind, id: string): string => `${kind === "transcript" ? "t" : "m"}:${id}`

// ── per-entry cap ────────────────────────────────────────────────────────────

export interface CappedTranscript {
  text: string
  start: number
  total: number
  /** True when messages were dropped from the front. */
  capped: boolean
}

/**
 * `text` is a JSON array of messages. When it is over `maxBytes`, keep the last `tail` messages (fewer if even
 * those are over the cap, never fewer than one) and say where they start in the full transcript.
 * Unparsable text is stored as it is only when small, else dropped (returns null).
 */
export function capTranscriptText(
  text: string,
  options: { maxBytes?: number; tail?: number } = {},
): CappedTranscript | null {
  const maxBytes = options.maxBytes ?? TRANSCRIPT_ENTRY_MAX_BYTES
  let tail = options.tail ?? TRANSCRIPT_TAIL_MESSAGES
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return text.length <= maxBytes ? { text, start: 0, total: 0, capped: false } : null
  }
  if (!Array.isArray(parsed)) return null
  const total = parsed.length
  if (text.length <= maxBytes) return { text, start: 0, total, capped: false }
  tail = Math.max(1, Math.min(tail, total))
  for (;;) {
    const kept = JSON.stringify(parsed.slice(total - tail))
    if (kept.length <= maxBytes || tail === 1) {
      // One message over the cap is still the one the user needs to see; keep it unless it is absurd.
      if (kept.length > maxBytes * 4) return null
      return { text: kept, start: total - tail, total, capped: true }
    }
    tail = Math.max(1, Math.floor(tail / 2))
  }
}

// ── the cache ────────────────────────────────────────────────────────────────

export interface TranscriptCacheOptions {
  maxBytes?: number
  entryMaxBytes?: number
  tail?: number
  now?: () => number
}

/**
 * LRU over everything stored: `put` evicts the least recently used records until the total is within `maxBytes`;
 * `get` marks a record as used. The index (key, size, last use) lives in memory and is written through.
 * A backend that fails never breaks the caller: reads return null, writes are dropped.
 */
export class PersistentTranscriptCache {
  private index = new Map<string, IndexRow>()
  private total = 0
  private ready: Promise<void> | null = null
  private readonly maxBytes: number
  private readonly entryMaxBytes: number
  private readonly tail: number
  private readonly now: () => number
  private lastTouchWrite = new Map<string, number>()
  private lastResync = 0
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly backend: CacheBackend, options: TranscriptCacheOptions = {}) {
    this.maxBytes = options.maxBytes ?? TRANSCRIPT_CACHE_MAX_BYTES
    this.entryMaxBytes = options.entryMaxBytes ?? TRANSCRIPT_ENTRY_MAX_BYTES
    this.tail = options.tail ?? TRANSCRIPT_TAIL_MESSAGES
    this.now = options.now ?? Date.now
  }

  private load(): Promise<void> {
    this.ready ??= this.backend
      .readIndex()
      .then((rows) => {
        for (const row of rows) {
          this.index.set(row.key, row)
          this.total += row.bytes
        }
      })
      .catch(() => {
        // Not opened: the next call tries again instead of working against an empty index for good.
        this.ready = null
      })
    return this.ready
  }

  /** Release the database connection; the next call opens it again. */
  close(): void {
    this.ready = null
    this.index.clear()
    this.total = 0
    try {
      this.backend.close?.()
    } catch {
      /* already closed */
    }
  }

  /**
   * Other windows of the same profile write to the same database: re-read the real index now and then, so the
   * size cap is judged against what is stored, not against this window's own writes.
   */
  private async resync(): Promise<void> {
    const now = this.now()
    if (now - this.lastResync < RESYNC_MS) return
    this.lastResync = now
    try {
      const rows = await this.backend.readIndex()
      this.index = new Map(rows.map((row) => [row.key, row]))
      this.total = rows.reduce((sum, row) => sum + row.bytes, 0)
    } catch {
      /* keep the index this window has */
    }
  }

  /** Writes and evictions run one after the other, so the index and the store agree. */
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task)
    this.queue = run.catch(() => {})
    return run
  }

  /** Total stored bytes (tests, diagnostics). */
  async size(): Promise<number> {
    await this.load()
    return this.total
  }

  async keys(): Promise<string[]> {
    await this.load()
    return [...this.index.keys()]
  }

  async getTranscript(subChatId: string): Promise<TranscriptRecord | null> {
    const record = await this.get(recordKey("transcript", subChatId))
    return record?.kind === "transcript" ? record : null
  }

  async getMeta(chatId: string): Promise<MetaRecord | null> {
    const record = await this.get(recordKey("meta", chatId))
    return record?.kind === "meta" ? record : null
  }

  private async get(key: string): Promise<CacheRecord | null> {
    await this.load()
    if (!this.index.has(key)) return null
    let record: CacheRecord | null = null
    try {
      record = await this.backend.read(key)
    } catch {
      record = null
    }
    if (!record) {
      await this.serial(async () => this.drop([key]))
      return null
    }
    // Recency is written at most once a minute per record: a read must stay cheap.
    const now = this.now()
    const row = this.index.get(key)
    if (row && now - (this.lastTouchWrite.get(key) ?? 0) > 60_000) {
      this.lastTouchWrite.set(key, now)
      row.lastUsed = now
      void this.backend.touch({ ...row }).catch(() => {})
    } else if (row) {
      row.lastUsed = now
    }
    return record
  }

  /**
   * Store a transcript. Over the per-entry cap only the last messages are kept (`start` says from where).
   * Returns what was stored, or null when it was not (unparsable and large, or the backend failed).
   */
  async putTranscript(input: {
    subChatId: string
    chatId: string
    revision: number
    text: string
    /** Set when `text` already starts at message `start` of `total` (a page), not at the beginning. */
    start?: number
    total?: number
  }): Promise<TranscriptRecord | null> {
    const capped = capTranscriptText(input.text, { maxBytes: this.entryMaxBytes, tail: this.tail })
    if (!capped) return null
    const start = (input.start ?? 0) + capped.start
    const total = input.total ?? capped.total
    const record: TranscriptRecord = {
      kind: "transcript",
      subChatId: input.subChatId,
      chatId: input.chatId,
      revision: input.revision,
      start,
      total: Math.max(total, start),
      text: capped.text,
      bytes: capped.text.length,
      savedAt: this.now(),
    }
    return (await this.put(recordKey("transcript", input.subChatId), record)) ? record : null
  }

  async putMeta(chatId: string, text: string): Promise<boolean> {
    if (text.length > META_ENTRY_MAX_BYTES) return false
    const record: MetaRecord = { kind: "meta", chatId, text, bytes: text.length, savedAt: this.now() }
    return this.put(recordKey("meta", chatId), record)
  }

  private async put(key: string, record: CacheRecord): Promise<boolean> {
    await this.load()
    if (record.bytes > this.maxBytes) return false
    return this.serial(async () => {
      await this.resync()
      const row: IndexRow = { key, bytes: record.bytes, lastUsed: this.now() }
      try {
        await this.backend.write(key, record, row)
      } catch (error) {
        // Out of quota: drop the least recently used records and try once more.
        if ((error as { name?: string } | null)?.name !== "QuotaExceededError") return false
        await this.evictBytes(key, Math.max(record.bytes * 2, Math.floor(this.total / 2)))
        try {
          await this.backend.write(key, record, row)
        } catch {
          return false
        }
      }
      const old = this.index.get(key)
      if (old) this.total -= old.bytes
      this.index.set(key, row)
      this.total += row.bytes
      if (this.total > this.maxBytes) await this.evict(key)
      return true
    })
  }

  /** Drop the least recently used records (never `keep`) until the total fits. */
  private async evict(keep: string): Promise<void> {
    const byAge = [...this.index.values()].filter((row) => row.key !== keep).sort((a, b) => a.lastUsed - b.lastUsed)
    const doomed: string[] = []
    let total = this.total
    for (const row of byAge) {
      if (total <= this.maxBytes) break
      doomed.push(row.key)
      total -= row.bytes
    }
    await this.drop(doomed)
  }

  /** Drop the least recently used records (never `keep`) until at least `bytes` are freed. */
  private async evictBytes(keep: string, bytes: number): Promise<void> {
    const byAge = [...this.index.values()].filter((row) => row.key !== keep).sort((a, b) => a.lastUsed - b.lastUsed)
    const doomed: string[] = []
    let freed = 0
    for (const row of byAge) {
      if (freed >= bytes) break
      doomed.push(row.key)
      freed += row.bytes
    }
    await this.drop(doomed)
  }

  private async drop(keys: string[]): Promise<void> {
    if (keys.length === 0) return
    try {
      await this.backend.remove(keys)
    } catch {
      /* the index still forgets them: a stale record is only space, never shown */
    }
    for (const key of keys) {
      const row = this.index.get(key)
      if (row) this.total -= row.bytes
      this.index.delete(key)
      this.lastTouchWrite.delete(key)
    }
  }

  async delete(kind: RecordKind, id: string): Promise<void> {
    await this.load()
    await this.serial(async () => this.drop([recordKey(kind, id)]))
  }

  /** Everything, for good (sign-out, server change, profile switch). */
  async clear(): Promise<void> {
    await this.load()
    await this.serial(async () => {
      try {
        await this.backend.clear()
      } catch {
        /* fall through: the index is emptied either way */
      }
      this.index.clear()
      this.lastTouchWrite.clear()
      this.total = 0
    })
  }
}

// ── backends ─────────────────────────────────────────────────────────────────

/** A backend in memory: tests, and the fallback when IndexedDB is unavailable. */
export function createMemoryBackend(): CacheBackend & { records: Map<string, CacheRecord> } {
  const records = new Map<string, CacheRecord>()
  const rows = new Map<string, IndexRow>()
  return {
    records,
    readIndex: async () => [...rows.values()].map((row) => ({ ...row })),
    read: async (key) => records.get(key) ?? null,
    write: async (key, record, row) => {
      records.set(key, record)
      rows.set(key, { ...row })
    },
    touch: async (row) => {
      if (rows.has(row.key)) rows.set(row.key, { ...row })
    },
    remove: async (keys) => {
      for (const key of keys) {
        records.delete(key)
        rows.delete(key)
      }
    },
    clear: async () => {
      records.clear()
      rows.clear()
    },
  }
}

const RECORDS = "records"
const INDEX = "index"

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error("transaction aborted"))
  })
}

const IDB_OPEN_TIMEOUT_MS = 5_000

export const transcriptDbName = (profileKey: string): string => `gora-transcripts:${profileKey}`

/** The IndexedDB backend: one database per profile with a payload store and a small index store. */
export function createIdbBackend(factory: IDBFactory, dbName: string): CacheBackend {
  let opened: Promise<IDBDatabase> | null = null
  const open = (): Promise<IDBDatabase> => {
    opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      // An open that neither succeeds nor fails (blocked, stalled) must not hang every later call.
      const timer = setTimeout(() => reject(new Error("indexedDB open timed out")), IDB_OPEN_TIMEOUT_MS)
      const req = factory.open(dbName, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        db.createObjectStore(RECORDS)
        db.createObjectStore(INDEX, { keyPath: "key" })
      }
      req.onsuccess = () => {
        clearTimeout(timer)
        const db = req.result
        // Another window deletes or upgrades the database: let go, and open again on the next call.
        db.onversionchange = () => {
          db.close()
          opened = null
        }
        resolve(db)
      }
      req.onerror = () => {
        clearTimeout(timer)
        reject(req.error)
      }
      req.onblocked = () => {
        clearTimeout(timer)
        reject(new Error("indexedDB open blocked"))
      }
    })
    opened.catch(() => {
      opened = null
    })
    return opened
  }
  return {
    close() {
      const pending = opened
      opened = null
      pending?.then((db) => db.close()).catch(() => {})
    },
    async readIndex() {
      const db = await open()
      return (await request(db.transaction(INDEX, "readonly").objectStore(INDEX).getAll())) as IndexRow[]
    },
    async read(key) {
      const db = await open()
      return ((await request(db.transaction(RECORDS, "readonly").objectStore(RECORDS).get(key))) as CacheRecord | undefined) ?? null
    },
    async write(key, record, row) {
      const db = await open()
      const tx = db.transaction([RECORDS, INDEX], "readwrite")
      tx.objectStore(RECORDS).put(record, key)
      tx.objectStore(INDEX).put(row)
      await done(tx)
    },
    async touch(row) {
      const db = await open()
      const tx = db.transaction(INDEX, "readwrite")
      tx.objectStore(INDEX).put(row)
      await done(tx)
    },
    async remove(keys) {
      const db = await open()
      const tx = db.transaction([RECORDS, INDEX], "readwrite")
      for (const key of keys) {
        tx.objectStore(RECORDS).delete(key)
        tx.objectStore(INDEX).delete(key)
      }
      await done(tx)
    },
    async clear() {
      const db = await open()
      const tx = db.transaction([RECORDS, INDEX], "readwrite")
      tx.objectStore(RECORDS).clear()
      tx.objectStore(INDEX).clear()
      await done(tx)
    },
  }
}

/** Delete a whole database (another profile's cache). Resolves false when it cannot be deleted now. */
export function deleteIdbDatabase(factory: IDBFactory, dbName: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const req = factory.deleteDatabase(dbName)
      req.onsuccess = () => resolve(true)
      req.onerror = () => resolve(false)
      req.onblocked = () => resolve(false)
    } catch {
      resolve(false)
    }
  })
}
