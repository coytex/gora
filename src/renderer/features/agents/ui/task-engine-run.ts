/** The run of a Task row in the chat: the sub-chat's Task runs carry the call's idempotency key (`subagents.taskRuns`). */
export interface TaskRunEngine {
  runId: string
  taskKey: string
  provider: string
  model: string | null
  effort: string | null
  /** Routing moved the run off the engine that was asked for: why. */
  moved?: string | null
  /** The engine reported another model than the one asked for: what was asked (the model above is the reported one). */
  askedModel?: string
  startedAt: number
}

/**
 * The run a Task call started. A key reused by a later call matches the run that started nearest to this row.
 * Without the row's start time, several runs under one key cannot be told apart: no run, so no wrong engine. Pure.
 */
export function pickTaskRun(runs: readonly TaskRunEngine[] | undefined, key: unknown, startedAt: number | null): TaskRunEngine | null {
  if (!runs || typeof key !== "string" || !key) return null
  const same = runs.filter((run) => run.taskKey === key)
  if (same.length === 0) return null
  if (startedAt === null) return new Set(same.map((run) => run.runId)).size === 1 ? same[0]! : null
  return same.reduce((a, b) => (Math.abs(b.startedAt - startedAt) < Math.abs(a.startedAt - startedAt) ? b : a))
}
