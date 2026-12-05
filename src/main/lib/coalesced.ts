/**
 * Single-flight with a short result cache, for server calls that many clients poll and that are costly to work out
 * (git, the whole transcript list, ...): callers that overlap share one computation, an answer stays valid for `ttlMs`,
 * `invalidate()` drops it at once (a run finished, a card was saved), and a caller waits at most `budgetMs` for a slow
 * computation: it then gets the last known answer (or `fallback`) while the computation goes on in the background and
 * fills the cache for the next call.
 */
export interface CoalescedOptions {
  ttlMs: number
  /** Longest a caller waits for a computation that is not cached; omitted: waits for it. */
  budgetMs?: number
  now?: () => number
}

interface Entry<T> {
  value: T
  at: number
  generation: number
}

export class CoalescedCache<T> {
  private readonly entries = new Map<string, Entry<T>>()
  private readonly flights = new Map<string, Promise<T>>()
  private generation = 0
  private readonly now: () => number

  constructor(private readonly options: CoalescedOptions) {
    this.now = options.now ?? Date.now
  }

  /** The cached answer for `key` if it is still fresh. */
  peek(key: string): T | undefined {
    const entry = this.entries.get(key)
    return entry && entry.generation === this.generation && this.now() - entry.at < this.options.ttlMs ? entry.value : undefined
  }

  /** Computations running now. */
  get inFlight(): number {
    return this.flights.size
  }

  invalidate(): void {
    this.generation += 1
    this.flights.clear()
  }

  async get(key: string, compute: () => Promise<T>, fallback?: T): Promise<T> {
    const fresh = this.peek(key)
    if (fresh !== undefined) return fresh
    let flight = this.flights.get(key)
    if (!flight) {
      const generation = this.generation
      const started = compute().then((value) => {
        // An answer of an older generation (a change came while it was being worked out) is no longer fresh, but it still
        // replaces older leftovers as the last known answer: with changes arriving all the time the cache would otherwise
        // never fill and every caller would only ever get the same stale list.
        const existing = this.entries.get(key)
        if (!existing || existing.generation <= generation) this.entries.set(key, { value, at: this.now(), generation })
        return value
      })
      flight = started
      this.flights.set(key, started)
      const clear = () => {
        if (this.flights.get(key) === started) this.flights.delete(key)
      }
      started.then(clear, clear)
    }
    const stale = this.entries.get(key)?.value
    const { budgetMs } = this.options
    const shared = flight
    try {
      if (budgetMs === undefined) return await shared
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<"late">((resolve) => {
        timer = setTimeout(() => resolve("late"), budgetMs)
        timer.unref?.()
      })
      const winner = await Promise.race([shared, late]).finally(() => clearTimeout(timer))
      if (winner !== "late") return winner
      // Still working: answer with what is known; the computation fills the cache when it ends
      shared.catch(() => undefined)
      if (stale !== undefined) return stale
      if (fallback !== undefined) return fallback
      return await shared
    } catch (error) {
      if (stale !== undefined) return stale
      throw error
    }
  }
}
