/**
 * Студия engines: the idle stop. A managed engine keeps a count of the jobs using it; when the last one ends a timer starts
 * and the container is stopped when it fires (the next job starts it again). `idleStopSec` 0 means never stop.
 */
export interface IdleStopperDeps {
  /** Seconds of idleness before the engine stops; read each time (the owner can change it). */
  idleStopSec(engineId: string): number
  stop(engineId: string): Promise<void>
  now?: () => number
  onError?: (engineId: string, error: unknown) => void
}

export class IdleStopper {
  readonly #refs = new Map<string, number>()
  readonly #timers = new Map<string, NodeJS.Timeout>()
  readonly #lastUsed = new Map<string, number>()
  readonly #deps: IdleStopperDeps

  constructor(deps: IdleStopperDeps) { this.#deps = deps }

  #now(): number { return (this.#deps.now ?? Date.now)() }

  refs(engineId: string): number { return this.#refs.get(engineId) ?? 0 }
  lastUsedAt(engineId: string): number | null { return this.#lastUsed.get(engineId) ?? null }

  /** A job starts using the engine: cancels a pending stop. Returns the release function (safe to call twice). */
  acquire(engineId: string): () => void {
    this.#clear(engineId)
    this.#refs.set(engineId, this.refs(engineId) + 1)
    this.#lastUsed.set(engineId, this.#now())
    let released = false
    return () => {
      if (released) return
      released = true
      this.#lastUsed.set(engineId, this.#now())
      const left = Math.max(0, this.refs(engineId) - 1)
      this.#refs.set(engineId, left)
      if (left === 0) this.arm(engineId)
    }
  }

  /** (Re)starts the idle countdown of an engine that nothing is using. */
  arm(engineId: string): void {
    this.#clear(engineId)
    if (this.refs(engineId) > 0) return
    const seconds = this.#deps.idleStopSec(engineId)
    if (!(seconds > 0)) return
    const timer = setTimeout(() => {
      this.#timers.delete(engineId)
      if (this.refs(engineId) > 0) return
      this.#deps.stop(engineId).catch((error) => this.#deps.onError?.(engineId, error))
    }, seconds * 1000)
    timer.unref?.()
    this.#timers.set(engineId, timer)
  }

  #clear(engineId: string): void {
    const timer = this.#timers.get(engineId)
    if (timer) clearTimeout(timer)
    this.#timers.delete(engineId)
  }

  forget(engineId: string): void {
    this.#clear(engineId)
    this.#refs.delete(engineId)
    this.#lastUsed.delete(engineId)
  }

  dispose(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer)
    this.#timers.clear()
  }
}
