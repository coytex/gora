import { StringDecoder } from "node:string_decoder"

/**
 * Batches terminal output so one `node-pty` read is not one WebSocket frame,
 * one IPC message and one `xterm.write`. `seq 1 200000` is ~19,000 reads; with
 * batching it is a few hundred frames.
 *
 * 1. Time-based batching: flushes BATCH_DURATION_MS after the first write.
 * 2. Size-based batching: flushes when the batch exceeds BATCH_MAX_SIZE (200KB).
 * 3. Echo path: a small write that arrives while nothing is pending and the
 *    last flush is older than BATCH_DURATION_MS goes out at once, so typing
 *    gets no added delay; only bursts are batched.
 * 4. UTF-8: a StringDecoder keeps multi-byte characters split across Buffer
 *    chunks together.
 */

export const BATCH_DURATION_MS = 16
export const BATCH_MAX_SIZE = 200 * 1024
/** Writes up to this many characters are "tiny" (a key echo, a prompt redraw). */
export const IMMEDIATE_MAX_CHARS = 256

export interface DataBatcherOptions {
  /** Flush a tiny write at once when idle. 0 turns the echo path off. */
  immediateBelow?: number
}

export class DataBatcher {
  private decoder: StringDecoder
  private buffer: string = ""
  private timeout: ReturnType<typeof setTimeout> | null = null
  private onFlush: (data: string) => void
  private immediateBelow: number
  private lastFlushAt = Number.NEGATIVE_INFINITY

  constructor(onFlush: (data: string) => void, options: DataBatcherOptions = {}) {
    this.decoder = new StringDecoder("utf8")
    this.onFlush = onFlush
    this.immediateBelow = options.immediateBelow ?? 0
  }

  write(data: Buffer | string): void {
    const decoded = typeof data === "string" ? data : this.decoder.write(data)
    if (decoded.length === 0) return

    if (
      this.buffer.length === 0 &&
      this.timeout === null &&
      decoded.length <= this.immediateBelow &&
      Date.now() - this.lastFlushAt >= BATCH_DURATION_MS
    ) {
      this.buffer = decoded
      this.flush()
      return
    }

    this.buffer += decoded

    if (this.buffer.length >= BATCH_MAX_SIZE) {
      this.flush()
      return
    }

    if (this.timeout === null) {
      this.timeout = setTimeout(() => this.flush(), BATCH_DURATION_MS)
    }
  }

  /** Flush any buffered data immediately. */
  flush(): void {
    if (this.timeout !== null) {
      clearTimeout(this.timeout)
      this.timeout = null
    }

    if (this.buffer.length > 0) {
      const data = this.buffer
      this.buffer = ""
      this.lastFlushAt = Date.now()
      this.onFlush(data)
    }
  }

  /** Flush what is left and any incomplete multi-byte sequence. */
  dispose(): void {
    this.flush()

    const remaining = this.decoder.end()
    if (remaining) {
      this.onFlush(remaining)
    }
  }
}
