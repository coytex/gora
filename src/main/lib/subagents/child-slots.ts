/**
 * Live Task children by engine slot and in all, across every parent. The
 * per-parent limit (limits.ts) bounds one execution; this bounds the server:
 * a wave of tasks that each fan out must not start dozens of agents at once,
 * and a local model's server runs one request at a time however many parents
 * ask. Pure counters: the bridge decides the caps and releases on a child's end.
 */
const held = new Map<string, number>()
let total = 0
let waiters: Array<() => void> = []

export function childrenOnSlot(key: string): number {
  return held.get(key) ?? 0
}

export function liveChildCount(): number {
  return total
}

/** A lease on one child place of `key` (released once), or null when the engine's cap or the global ceiling is reached. */
export function tryAcquireChildSlot(key: string, engineCap: number, globalMax: number): (() => void) | null {
  if (total >= globalMax || childrenOnSlot(key) >= engineCap) return null
  held.set(key, childrenOnSlot(key) + 1)
  total += 1
  let released = false
  return () => {
    if (released) return
    released = true
    const left = childrenOnSlot(key) - 1
    if (left > 0) held.set(key, left)
    else held.delete(key)
    total -= 1
    const wake = waiters
    waiters = []
    for (const resolve of wake) resolve()
  }
}

/** Resolves when any child place is released, or after `timeoutMs` (limits can lift without a release). */
export function whenChildSlotFreed(timeoutMs: number): Promise<void> {
  return new Promise<void>(resolve => {
    const wake = () => { clearTimeout(timer); resolve() }
    const timer = setTimeout(() => {
      waiters = waiters.filter(item => item !== wake)
      resolve()
    }, timeoutMs)
    timer.unref?.()
    waiters.push(wake)
  })
}

export function childSlotsSnapshot(): { total: number; byKey: Record<string, number> } {
  return { total, byKey: Object.fromEntries(held) }
}

/** Test helper: forget every lease. */
export function resetChildSlotsForTests(): void {
  held.clear()
  total = 0
  waiters = []
}
