/**
 * The performance log file of the desktop app: JSON lines in
 * <logs>/perf.log (~/Library/Logs/Gora on a Mac), rotated by size. Electron
 * wiring is in ./start.ts; this file has none, so it runs in tests as is.
 *
 * Every event passes `sanitizePerfEvent` right before it becomes a line —
 * the renderer's batches too — so the file holds timings, sizes, names and
 * ids only (src/shared/perf-log.ts).
 */
import { appendFileSync, mkdirSync } from "node:fs"
import { appendFile, mkdir, rename, rm, stat } from "node:fs/promises"
import { join } from "node:path"
import { PERF_BATCH_MAX, PERF_SUSPEND_MS, sanitizePerfEvent } from "../../../shared/perf-log"

export const PERF_LOG_FILE = "perf.log"

/**
 * Where this process writes its performance log. The installed app uses
 * <logs>/perf.log; an isolated profile (GORA_USER_DATA_DIR) keeps its own folder
 * and a dev run writes perf-dev.log, so a second process never appends to or
 * rotates the owner's real log.
 */
export function perfLogLocation(options: { logsDir: string; userDataDir?: string; dev: boolean }): { dir: string; name: string } {
  if (options.userDataDir) return { dir: join(options.userDataDir, "logs"), name: PERF_LOG_FILE }
  return { dir: options.logsDir, name: options.dev ? "perf-dev.log" : PERF_LOG_FILE }
}
/** 2 MB x 3: perf.log, perf.log.1, perf.log.2. */
export const PERF_LOG_MAX_BYTES = 2 * 1024 * 1024
export const PERF_LOG_FILES = 3
/** Lines wait this long so a burst is one append. */
const WRITE_DELAY_MS = 1_000
/** Lines held while the disk does not keep up; more are dropped. */
const PENDING_MAX = 2_000

/** The sampling timer of monitorEventLoopDelay: native, 20 wake-ups a second, no JavaScript. */
export const LOOP_RESOLUTION_MS = 50
export const LOOP_REPORT_MS = 10_000
/** A 10 s window is logged when its p99 or its worst delay reaches these. */
export const LOOP_P99_MS = 50
export const LOOP_MAX_MS = 100

export interface PerfLogWriter {
  readonly dir: string
  readonly file: string
  /** `wc`: the webContents a renderer event came from. */
  write(source: "main" | "renderer", raw: unknown, wc?: number): void
  /** Resolves when everything written so far is on disk. Never rejects. */
  flush(): Promise<void>
  /** For quit: what is still pending, appended synchronously. */
  flushSync(): void
}

export function createPerfLogWriter(options: { dir: string; name?: string; maxBytes?: number; files?: number }): PerfLogWriter {
  const file = join(options.dir, options.name ?? PERF_LOG_FILE)
  const maxBytes = options.maxBytes ?? PERF_LOG_MAX_BYTES
  const files = options.files ?? PERF_LOG_FILES
  let pending: string[] = []
  let timer: ReturnType<typeof setTimeout> | null = null
  /** Bytes in perf.log; null until read from disk (and again after a failed write). */
  let size: number | null = null
  let chain: Promise<void> = Promise.resolve()

  const rotate = async () => {
    await rm(`${file}.${files - 1}`, { force: true })
    for (let index = files - 1; index >= 1; index--) {
      await rename(index === 1 ? file : `${file}.${index - 1}`, `${file}.${index}`).catch(() => {})
    }
  }

  const drain = async () => {
    if (!pending.length) return
    const data = pending.join("")
    pending = []
    const bytes = Buffer.byteLength(data)
    await mkdir(options.dir, { recursive: true })
    if (size === null) size = await stat(file).then((found) => found.size, () => 0)
    if (size > 0 && size + bytes > maxBytes) {
      await rotate()
      size = 0
    }
    await appendFile(file, data)
    size += bytes
  }

  const flush = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    // A log that cannot be written must not take the app down with it.
    chain = chain.then(drain).catch(() => {
      size = null
    })
    return chain
  }

  return {
    dir: options.dir,
    file,
    write(source, raw, wc) {
      const event = sanitizePerfEvent(raw)
      if (!event || pending.length >= PENDING_MAX) return
      const { t, kind, ...fields } = event
      if (wc !== undefined) fields.wc = wc
      pending.push(`${JSON.stringify({ t: new Date(t).toISOString(), src: source, kind, ...fields })}\n`)
      if (!timer) {
        timer = setTimeout(() => {
          timer = null
          void flush()
        }, WRITE_DELAY_MS)
        timer.unref?.()
      }
    },
    flush,
    flushSync() {
      if (!pending.length) return
      const data = pending.join("")
      pending = []
      try {
        mkdirSync(options.dir, { recursive: true })
        appendFileSync(file, data)
        size = null
      } catch {
        // Quitting: nothing left to do about it.
      }
    },
  }
}

/**
 * A batch from a renderer. The renderer is not trusted to have redacted:
 * each event goes through the writer's check like any other.
 */
export function writeRendererBatch(writer: Pick<PerfLogWriter, "write">, message: unknown, wc: number): void {
  const events = (message as { events?: unknown } | null | undefined)?.events
  if (!Array.isArray(events)) return
  // + 1: a full batch ends with its `dropped` count.
  for (const event of events.slice(0, PERF_BATCH_MAX + 1)) writer.write("renderer", event, wc)
}

/**
 * What a monitorEventLoopDelay histogram says about the last window, or null
 * when the main process's event loop was not held up. The histogram counts
 * the sampling interval itself, so that is taken off.
 */
export function describeLoopDelay(
  histogram: { max: number; mean: number; percentile(percentile: number): number },
  resolutionMs = LOOP_RESOLUTION_MS,
): { kind: "main-loop" | "resume"; ms?: number; p99?: number; max?: number; mean?: number } | null {
  const delay = (nanoseconds: number) => Math.max(0, nanoseconds / 1e6 - resolutionMs)
  const p99 = delay(histogram.percentile(99))
  const max = delay(histogram.max)
  if (max >= PERF_SUSPEND_MS) return { kind: "resume", ms: max }
  if (p99 < LOOP_P99_MS && max < LOOP_MAX_MS) return null
  return { kind: "main-loop", p99, max, mean: delay(histogram.mean) }
}
