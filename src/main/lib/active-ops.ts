/**
 * What the server is busy with right now, by name: tRPC calls and background computations register while they run, so a
 * memory warning (src/server/heap-watchdog.ts) can name the long-running ones. Bookkeeping only, no behaviour.
 */
interface Operation {
  name: string
  startedAt: number
}

const operations = new Map<number, Operation>()
let sequence = 0

/** Register an operation; call the returned function when it ends. */
export function beginOperation(name: string, now: () => number = Date.now): () => void {
  const id = ++sequence
  operations.set(id, { name, startedAt: now() })
  return () => void operations.delete(id)
}

export interface ActiveOperation {
  name: string
  count: number
  oldestMs: number
}

/** Running operations grouped by name, the longest-running first. */
export function activeOperations(limit = 8, now: number = Date.now()): ActiveOperation[] {
  const grouped = new Map<string, ActiveOperation>()
  for (const op of operations.values()) {
    const age = Math.max(0, now - op.startedAt)
    const seen = grouped.get(op.name)
    if (seen) {
      seen.count += 1
      seen.oldestMs = Math.max(seen.oldestMs, age)
    } else grouped.set(op.name, { name: op.name, count: 1, oldestMs: age })
  }
  return [...grouped.values()].sort((a, b) => b.oldestMs - a.oldestMs).slice(0, limit)
}
