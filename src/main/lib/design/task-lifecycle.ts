/**
 * What the design layer does when a project task changes status (called from `updateTask` in project-orchestrator/repository.ts, the one
 * place every status change goes through): a task that ended (done, failed, cancelled) lets go of every screen its chat claimed, so a
 * finished or cancelled task never leaves a screen locked for the rest of the six hours; and the registry of the build tasks plan_build
 * made keeps the task's status, which is what «in progress» reads. Never throws: a failure here must not stop a task from changing status.
 */
import type { KvSqlite } from "../db/kv"
import { releaseScreens } from "./profile-store"
import { DESIGN_BUILD_PREFIX, setDesignTaskStatus } from "./pipeline/state"

export interface TaskStatusEvent {
  projectId: string
  taskId: string
  /** The task's own chat: a claim made by the task agent has this id in `by`. */
  taskChatId: string
  idempotencyKey: string
  status: string
}

export const TASK_ENDED_STATUSES: ReadonlySet<string> = new Set(["done", "failed", "cancelled"])

/** The screens released (for tests and logs). */
export function designTaskStatusChanged(event: TaskStatusEvent, now: number = Date.now(), sqlite?: KvSqlite): string[] {
  try {
    if (event.idempotencyKey.startsWith(DESIGN_BUILD_PREFIX)) setDesignTaskStatus(event.projectId, event.taskId, event.status, sqlite)
    if (!TASK_ENDED_STATUSES.has(event.status)) return []
    return releaseScreens(event.projectId, event.taskChatId, "all", now, sqlite)
  } catch {
    return []
  }
}
