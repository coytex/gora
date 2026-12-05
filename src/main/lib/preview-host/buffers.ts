/**
 * What the preview host remembers about the page: a console and a network ring buffer (500 entries each),
 * counters that live here (the badge never needs the entries), and a batcher so a noisy page cannot flood the
 * renderer. Entries hold text only: no headers except the allowlisted few, no request bodies, no form values.
 */
import type { ConsoleEntry, ConsoleLevel, EntryKind, NetworkEntry, PreviewCounts } from "../../../shared/preview-host"

export const PREVIEW_BUFFER_SIZE = 500
export const PREVIEW_MIRROR_SIZE = 200
const TEXT_LIMIT = 2_000

export class RingBuffer<T> {
  private items: T[] = []
  constructor(private readonly capacity: number) {}
  push(item: T): void {
    this.items.push(item)
    if (this.items.length > this.capacity) this.items.splice(0, this.items.length - this.capacity)
  }
  toArray(): T[] {
    return this.items.slice()
  }
  clear(): void {
    this.items = []
  }
  get size(): number {
    return this.items.length
  }
}

export type { ConsoleEntry, ConsoleLevel, EntryKind, NetworkEntry, PreviewCounts } from "../../../shared/preview-host"

export class PreviewLog {
  private readonly consoleBuffer = new RingBuffer<ConsoleEntry>(PREVIEW_BUFFER_SIZE)
  private readonly networkBuffer = new RingBuffer<NetworkEntry>(PREVIEW_BUFFER_SIZE)
  private readonly pending = new Map<string, NetworkEntry>()
  private nextId = 1
  private consoleTotal = 0
  private warnings = 0
  private errors = 0
  private networkTotal = 0
  private failed = 0

  addConsole(input: { level: ConsoleLevel; text: string; source?: string; ts?: number }): ConsoleEntry {
    const entry: ConsoleEntry = {
      id: this.nextId++,
      ts: input.ts ?? Date.now(),
      level: input.level,
      text: input.text.length > TEXT_LIMIT ? `${input.text.slice(0, TEXT_LIMIT)}…` : input.text,
      ...(input.source ? { source: input.source } : {}),
    }
    this.consoleBuffer.push(entry)
    this.consoleTotal++
    if (entry.level === "warn") this.warnings++
    if (entry.level === "error" || entry.level === "exception") this.errors++
    return entry
  }

  requestStarted(input: { requestId: string; method: string; url: string; type?: string; ts?: number }): NetworkEntry {
    const entry: NetworkEntry = { id: this.nextId++, requestId: input.requestId, ts: input.ts ?? Date.now(), method: input.method, url: input.url, type: input.type }
    // A redirect reuses the request id: the earlier hop stays in the log as it was.
    this.pending.set(input.requestId, entry)
    this.networkBuffer.push(entry)
    this.networkTotal++
    // Requests that never finish must not pin memory
    if (this.pending.size > PREVIEW_BUFFER_SIZE * 2) {
      const oldest = this.pending.keys().next().value
      if (oldest !== undefined) this.pending.delete(oldest)
    }
    return entry
  }

  responseReceived(requestId: string, response: { status: number; statusText?: string; headers?: Record<string, string>; type?: string }, ts = Date.now()): NetworkEntry | null {
    const entry = this.pending.get(requestId)
    if (!entry) return null
    entry.status = response.status
    entry.statusText = response.statusText
    if (response.type) entry.type = response.type
    if (response.headers && Object.keys(response.headers).length) entry.headers = response.headers
    entry.durationMs = Math.max(0, ts - entry.ts)
    if (response.status >= 400) this.failed++
    return entry
  }

  requestFinished(requestId: string, size?: number, ts = Date.now()): NetworkEntry | null {
    const entry = this.pending.get(requestId)
    if (!entry) return null
    if (size !== undefined) entry.size = size
    entry.durationMs ??= Math.max(0, ts - entry.ts)
    this.pending.delete(requestId)
    return entry
  }

  requestFailed(requestId: string, errorText: string, canceled: boolean, ts = Date.now()): NetworkEntry | null {
    const entry = this.pending.get(requestId)
    if (!entry) return null
    this.pending.delete(requestId)
    if (canceled) return entry
    entry.failed = errorText
    entry.durationMs ??= Math.max(0, ts - entry.ts)
    this.failed++
    return entry
  }

  counts(): PreviewCounts {
    return {
      console: this.consoleTotal,
      warnings: this.warnings,
      errors: this.errors,
      network: this.networkTotal,
      failedRequests: this.failed,
      badge: this.errors + this.failed,
    }
  }

  consoleEntries(options: { errorsOnly?: boolean; limit?: number } = {}): ConsoleEntry[] {
    const all = this.consoleBuffer.toArray()
    const list = options.errorsOnly ? all.filter((entry) => entry.level === "error" || entry.level === "exception") : all
    return list.slice(-(options.limit ?? PREVIEW_MIRROR_SIZE))
  }

  networkEntries(options: { errorsOnly?: boolean; limit?: number } = {}): NetworkEntry[] {
    const all = this.networkBuffer.toArray()
    const list = options.errorsOnly ? all.filter((entry) => entry.failed !== undefined || (entry.status ?? 0) >= 400) : all
    return list.slice(-(options.limit ?? PREVIEW_MIRROR_SIZE))
  }

  clear(kind: EntryKind): void {
    if (kind === "console") {
      this.consoleBuffer.clear()
      this.consoleTotal = 0
      this.warnings = 0
      this.errors = 0
    } else {
      this.networkBuffer.clear()
      this.pending.clear()
      this.networkTotal = 0
      this.failed = 0
    }
  }
}

/** Collects items and hands them over at most once per `ms`, newest `max` only. */
export class Batcher<T> {
  private items: T[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  constructor(
    private readonly ms: number,
    private readonly max: number,
    private readonly flush: (items: T[]) => void,
  ) {}
  push(item: T): void {
    this.items.push(item)
    if (this.items.length > this.max) this.items.splice(0, this.items.length - this.max)
    if (!this.timer) this.timer = setTimeout(() => this.drain(), this.ms)
  }
  drain(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (!this.items.length) return
    const items = this.items
    this.items = []
    this.flush(items)
  }
  cancel(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.items = []
  }
}
