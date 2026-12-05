/**
 * Startup step timing (main.log). One `[startup] <step> <ms>ms` line per
 * step of the launch sequence, plus `[startup] loop blocked <ms>ms (during
 * <step>)` when the main-process event loop stalled while a step ran. Only
 * names and durations are logged, never content, so the next startup
 * regression shows itself in main.log without a profiler.
 *
 * A stall that no step explains is reported as "(between steps)": something
 * outside the timed sequence (a native call, a prompt of the OS) blocked.
 */

const SLOW_STEP_MS = 250
const WATCH_INTERVAL_MS = 50
const WATCH_STALL_MS = 200
const WATCH_WINDOW_MS = 45_000

const running = new Set<string>()
let watchTimer: ReturnType<typeof setInterval> | null = null

const now = () => Number(process.hrtime.bigint() / 1_000_000n)
const round = (value: number) => Math.round(value)

function report(name: string, ms: number): void {
  console.log(`[startup] ${name} ${round(ms)}ms${ms >= SLOW_STEP_MS ? " (slow)" : ""}`)
}

/** Times a synchronous step. The line is written even when the step throws. */
export function startupStepSync<T>(name: string, run: () => T): T {
  const begin = now()
  running.add(name)
  try {
    return run()
  } finally {
    running.delete(name)
    report(name, now() - begin)
  }
}

/** Times an async step: wall time from the call until the promise settles. */
export async function startupStep<T>(name: string, run: () => Promise<T> | T): Promise<T> {
  const begin = now()
  running.add(name)
  try {
    return await run()
  } finally {
    running.delete(name)
    report(name, now() - begin)
  }
}

/** A point in the launch sequence: `[startup] <name> at <ms>ms` since the process started. */
export function startupMark(name: string): void {
  console.log(`[startup] ${name} at ${round(process.uptime() * 1000)}ms`)
}

/** Steps that started and have not finished (for tests and the loop watch). */
export function runningStartupSteps(): string[] {
  return [...running]
}

/**
 * Watches the event loop for the first moments of the app: a 50 ms timer that
 * fires 200 ms or more late means the main thread was blocked. Stops by itself
 * after 45 s and never keeps the process alive.
 */
export function startStartupLoopWatch(options: { windowMs?: number } = {}): () => void {
  if (watchTimer) return stopStartupLoopWatch
  const started = now()
  let last = started
  watchTimer = setInterval(() => {
    const at = now()
    const late = at - last - WATCH_INTERVAL_MS
    last = at
    if (late >= WATCH_STALL_MS) {
      const during = [...running]
      console.log(`[startup] loop blocked ${round(late)}ms (during ${during.length ? during.join(", ") : "between steps"})`)
    }
    if (at - started > (options.windowMs ?? WATCH_WINDOW_MS)) stopStartupLoopWatch()
  }, WATCH_INTERVAL_MS)
  watchTimer.unref?.()
  return stopStartupLoopWatch
}

export function stopStartupLoopWatch(): void {
  if (watchTimer) clearInterval(watchTimer)
  watchTimer = null
}
