/** A sliding-window counter per key (an IP address), bounded in memory. */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>()

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  private prune(key: string, at: number): number[] {
    const list = (this.hits.get(key) ?? []).filter((time) => at - time < this.windowMs)
    if (list.length === 0) this.hits.delete(key)
    else this.hits.set(key, list)
    return list
  }

  /** Seconds the key must wait (0 = it may go on). Does not count. */
  retryAfter(key: string): number {
    const at = this.now()
    const list = this.prune(key, at)
    if (list.length < this.max) return 0
    return Math.max(1, Math.ceil((list[0]! + this.windowMs - at) / 1000))
  }

  /** Count one event; returns the seconds to wait when this one was over the limit (0 = fine). */
  hit(key: string): number {
    const at = this.now()
    const list = this.prune(key, at)
    if (list.length >= this.max) return Math.max(1, Math.ceil((list[0]! + this.windowMs - at) / 1000))
    list.push(at)
    this.hits.set(key, list)
    if (this.hits.size > 5_000) for (const other of [...this.hits.keys()]) this.prune(other, at)
    return 0
  }

  reset(key: string): void {
    this.hits.delete(key)
  }
}
