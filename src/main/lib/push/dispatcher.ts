/**
 * When something new starts waiting for the owner, every registered phone that is not subscribed live gets one wake-up.
 * A burst of changes is one push (debounce); a failed push is not retried (the next real change tries again).
 */
import type { WakeResult } from "./wake"

export interface WakeTarget {
  deviceId: string
  endpoint: string
}

export interface DispatcherDeps {
  targets: () => WakeTarget[]
  isLive: (deviceId: string) => boolean
  send: (endpoint: string) => Promise<WakeResult>
  drop: (deviceId: string) => void
}

export class WakeDispatcher {
  private timer: ReturnType<typeof setTimeout> | null = null
  private flushing: Promise<void> = Promise.resolve()

  constructor(
    private readonly deps: DispatcherDeps,
    private readonly debounceMs = 1_500,
  ) {}

  /** Something new is waiting. Calls close together make one flush. */
  request(): void {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.flushing = this.flush()
    }, this.debounceMs)
    this.timer.unref?.()
  }

  /** Wake the phones that are not live now. Resolves when every send has finished. */
  async flush(): Promise<void> {
    const targets = this.deps.targets().filter((target) => !this.deps.isLive(target.deviceId))
    await Promise.all(
      targets.map(async (target) => {
        if ((await this.deps.send(target.endpoint)) === "gone") this.deps.drop(target.deviceId)
      }),
    )
  }

  /** For tests and shutdown: wait for the flush in flight. */
  idle(): Promise<void> {
    return this.flushing
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}

/** Remembers which waiting items were seen; says whether a new list holds one that was not there before. The first list is only the baseline. */
export class NewItemDetector {
  private seen: Set<string> | null = null

  observe(ids: string[]): boolean {
    const next = new Set(ids)
    const previous = this.seen
    this.seen = next
    if (!previous) return false
    return ids.some((id) => !previous.has(id))
  }

  /** Nobody to wake: forget the baseline so the first list after a registration is not mistaken for news. */
  reset(): void {
    this.seen = null
  }
}
