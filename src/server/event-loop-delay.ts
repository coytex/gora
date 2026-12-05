/**
 * Event-loop delay log of the server process. Every `intervalMs` (10 s) one
 * line with p50 / p99 / max delay, written only when the loop was actually
 * held up: p99 at or above `p99ThresholdMs`, or one stall at or above
 * `maxThresholdMs` (a half-second stall every few seconds is under 1% of the
 * samples, so p99 alone would stay silent about it).
 */
import { monitorEventLoopDelay } from "node:perf_hooks"

const RESOLUTION_MS = 20

export interface EventLoopDelayLogOptions {
  intervalMs?: number
  p99ThresholdMs?: number
  maxThresholdMs?: number
  log?: (line: string) => void
}

/** Start the log; the returned function stops it. */
export function startEventLoopDelayLog(options: EventLoopDelayLogOptions = {}): () => void {
  const intervalMs = options.intervalMs ?? 10_000
  const p99ThresholdMs = options.p99ThresholdMs ?? 50
  const maxThresholdMs = options.maxThresholdMs ?? 200
  const log = options.log ?? ((line: string) => console.log(line))

  const histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS })
  histogram.enable()
  // The histogram holds the time between its own ticks: a free loop reads RESOLUTION_MS.
  const delayMs = (nanoseconds: number) => Math.max(0, Math.round(nanoseconds / 1e6 - RESOLUTION_MS))
  const timer = setInterval(() => {
    if (histogram.count > 0) {
      const p99 = delayMs(histogram.percentile(99))
      const max = delayMs(histogram.max)
      if (p99 >= p99ThresholdMs || max >= maxThresholdMs) {
        log(`[perf] event loop delay over ${Math.round(intervalMs / 1000)}s: p50 ${delayMs(histogram.percentile(50))}ms p99 ${p99}ms max ${max}ms`)
      }
    }
    histogram.reset()
  }, intervalMs)
  timer.unref?.()
  return () => {
    clearInterval(timer)
    histogram.disable()
  }
}
