/**
 * Picture work on the server, one at a time: a headless browser is heavy (and every one holds pids), so captures of
 * «Результаты» and the agents' own screenshots go through this queue. Each run has a time limit that also aborts it
 * (the task gets a signal and is raced against the clock, so a stuck browser never blocks the queue), and each kind of
 * work has a cap per window (at most N starts per 10 minutes). Pure: the clock is injected for tests.
 */

export class CaptureCancelled extends Error {
  constructor(message = "capture cancelled") {
    super(message)
    this.name = "CaptureCancelled"
  }
}

export class CaptureRateLimited extends Error {
  constructor(readonly retryInMs: number) {
    super(`capture rate limit: try again in ${Math.ceil(retryInMs / 1000)} s`)
    this.name = "CaptureRateLimited"
  }
}

export class CaptureTimedOut extends Error {
  constructor() {
    super("capture timed out")
    this.name = "CaptureTimedOut"
  }
}

export interface CaptureCap {
  /** Which budget the run counts against (kinds of work do not eat each other's). */
  key: string
  max: number
  windowMs: number
}

interface Queued {
  run: () => void
  cancel: () => void
}

export class CaptureLimiter {
  private readonly starts = new Map<string, number[]>()
  private readonly queue: Queued[] = []
  private current: AbortController | null = null
  private running = false
  private generation = 0

  constructor(private readonly now: () => number = Date.now) {}

  /** Can a run under this cap start now (without queueing)? `retryInMs` says when the oldest start leaves the window. */
  check(cap: CaptureCap): { ok: true } | { ok: false; retryInMs: number } {
    const recent = this.recent(cap)
    if (recent.length < cap.max) return { ok: true }
    return { ok: false, retryInMs: Math.max(1_000, recent[0]! + cap.windowMs - this.now()) }
  }

  private recent(cap: CaptureCap): number[] {
    const fresh = (this.starts.get(cap.key) ?? []).filter((at) => at > this.now() - cap.windowMs)
    this.starts.set(cap.key, fresh)
    return fresh
  }

  get busy(): boolean {
    return this.running || this.queue.length > 0
  }

  /**
   * Run `task` when every earlier one has finished. The cap is checked when the call is made (a full budget rejects at
   * once with `CaptureRateLimited`) and counted when the run starts.
   */
  run<T>(task: (signal: AbortSignal) => Promise<T>, options: { timeoutMs: number; cap?: CaptureCap; /** Goes before the waiting runs of lower priority. */ priority?: boolean; /** Gives up (CaptureTimedOut) when it has not started within this long. */ queueTimeoutMs?: number }): Promise<T> {
    const { cap } = options
    if (cap) {
      const verdict = this.check(cap)
      if (!verdict.ok) return Promise.reject(new CaptureRateLimited(verdict.retryInMs))
    }
    const generation = this.generation
    return new Promise<T>((resolve, reject) => {
      const entry: Queued = {
        cancel: () => reject(new CaptureCancelled()),
        run: () => {
          if (generation !== this.generation) {
            reject(new CaptureCancelled())
            this.next()
            return
          }
          this.running = true
          if (cap) this.recent(cap).push(this.now())
          const controller = new AbortController()
          this.current = controller
          let timer: ReturnType<typeof setTimeout> | undefined
          const clock = new Promise<never>((_, fail) => {
            timer = setTimeout(() => {
              controller.abort()
              fail(new CaptureTimedOut())
            }, options.timeoutMs)
          })
          let work: Promise<T>
          try {
            work = task(controller.signal)
          } catch (error) {
            work = Promise.reject(error)
          }
          // A task that ignores the signal still ends here: the clock wins and the queue moves on
          void Promise.race([work, clock])
            .then(resolve, (error) => reject(controller.signal.aborted && !(error instanceof CaptureTimedOut) ? new CaptureCancelled() : error))
            .finally(() => {
              if (timer) clearTimeout(timer)
              work.catch(() => undefined)
              this.current = null
              this.running = false
              this.next()
            })
        },
      }
      if (options.priority) this.queue.unshift(entry)
      else this.queue.push(entry)
      if (options.queueTimeoutMs !== undefined) {
        const waitTimer = setTimeout(() => {
          const at = this.queue.indexOf(entry)
          if (at < 0) return
          this.queue.splice(at, 1)
          reject(new CaptureTimedOut())
        }, options.queueTimeoutMs)
        const clear = () => clearTimeout(waitTimer)
        const started = entry.run
        entry.run = () => {
          clear()
          started()
        }
      }
      if (!this.running) this.next()
    })
  }

  private next(): void {
    if (this.running) return
    const entry = this.queue.shift()
    if (entry) entry.run()
  }

  /** Quit, or the owner turned the pictures off: stop the running capture and drop the waiting ones. */
  abortAll(): void {
    this.generation++
    const waiting = this.queue.splice(0)
    for (const entry of waiting) entry.cancel()
    this.current?.abort()
  }
}
