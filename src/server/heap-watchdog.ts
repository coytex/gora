/**
 * Heap watchdog of the server process. Logging only, nothing changes in how the server behaves: every few minutes one
 * debug line with the heap in use, and a clear warning line with the longest-running operations and the largest
 * registered memory consumers (memory-probes.ts) once the heap passes 75% of V8's limit (so the next out-of-memory
 * crash is not silent about what was going on). The heap is sampled every 30 s: a runaway grows from a normal level
 * to the limit in about a minute, which a 3-minute sample never saw.
 */
import { getHeapStatistics } from "node:v8"
import { describeMemoryProbes } from "./memory-probes"

export interface HeapWatchdogOptions {
  intervalMs?: number
  /** Share of the heap limit above which the warning is written. */
  warnShare?: number
  /** Repeat the warning at most this often. */
  warnEveryMs?: number
  stats?: () => { usedHeap: number; heapLimit: number; rss: number; external: number }
  describeOperations?: () => string
  /** The largest registered consumers, e.g. `describeMemoryProbes`. Defaults to the shared probe registry. */
  describeConsumers?: () => string
  /** Write the plain `[heap]` line at most this often (the check itself runs every `intervalMs`). Default 3 minutes. */
  debugEveryMs?: number
  debug?: (line: string) => void
  warn?: (line: string) => void
  now?: () => number
}

const mb = (bytes: number): string => `${Math.round(bytes / 1048576)}MB`

function readStats() {
  const heap = getHeapStatistics()
  const usage = process.memoryUsage()
  return { usedHeap: heap.used_heap_size, heapLimit: heap.heap_size_limit, rss: usage.rss, external: usage.external + usage.arrayBuffers }
}

/** One check; returns the warning line when one was written. */
export function heapWatchdogTick(state: { lastWarnAt: number; lastDebugAt?: number }, options: HeapWatchdogOptions = {}): string | null {
  const stats = (options.stats ?? readStats)()
  const now = (options.now ?? Date.now)()
  const share = stats.heapLimit > 0 ? stats.usedHeap / stats.heapLimit : 0
  const base = `heapUsed ${mb(stats.usedHeap)} of ${mb(stats.heapLimit)} (${Math.round(share * 100)}%) rss ${mb(stats.rss)} external ${mb(stats.external)}`
  const warnShare = options.warnShare ?? 0.75
  // The plain line keeps its old rhythm; a heap that is growing (over half the warning level) is written every time.
  if (now - (state.lastDebugAt ?? -Infinity) >= (options.debugEveryMs ?? 180_000) || share > warnShare * 0.66) {
    state.lastDebugAt = now
    ;(options.debug ?? ((line: string) => console.debug(line)))(`[heap] ${base}`)
  }
  if (share <= warnShare) return null
  if (now - state.lastWarnAt < (options.warnEveryMs ?? 60_000)) return null
  state.lastWarnAt = now
  let operations = ""
  try {
    operations = (options.describeOperations ?? (() => ""))()
  } catch {
    /* the warning is still worth writing */
  }
  let consumers = ""
  try {
    consumers = (options.describeConsumers ?? (() => describeMemoryProbes()))()
  } catch {
    /* same */
  }
  const line = `[heap] WARNING heap above ${Math.round(warnShare * 100)}% of its limit: ${base}${operations ? `; busy with: ${operations}` : ""}${consumers ? `; largest consumers: ${consumers}` : ""}`
  ;(options.warn ?? ((text: string) => console.warn(text)))(line)
  return line
}

/** Start the watchdog; the returned function stops it. */
export function startHeapWatchdog(options: HeapWatchdogOptions = {}): () => void {
  const state: { lastWarnAt: number; lastDebugAt?: number } = { lastWarnAt: -Infinity }
  const timer = setInterval(() => {
    try {
      heapWatchdogTick(state, options)
    } catch {
      /* logging must never take the server down */
    }
  }, options.intervalMs ?? 30_000)
  timer.unref?.()
  return () => clearInterval(timer)
}
