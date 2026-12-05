/**
 * What retry, reassign and send may do with a task in each state: ONE table, used by the runner (what it accepts) and by
 * `monitor` / `get` (what it tells the main agent). Before, each action read its own status (the stored one, or the one
 * derived from runs and questions) and answered differently for the same task: «A running task cannot be retried»,
 * «The task is done; create a new task» and `needs_input` from monitor, all about one task.
 *
 * The state is the DERIVED one (`getTaskExecutionView(task).status`): what the owner sees and monitor prints.
 */

export interface TaskActionState {
  /** The derived status. */
  status: string
  /** A turn of the task is in flight (a run of its own, or a subagent's). */
  live?: boolean
  /** Queued, and every open prerequisite was cancelled (see `held` in the runner's dependency state). */
  held?: boolean
}

export interface TaskActionPolicy {
  /** null: the action is accepted; else why not and what to do instead. */
  retry: string | null
  reassign: string | null
  send: string | null
}

/** Model-facing hints, kept in one place so the three actions say the same thing about the same state. */
// i18n-ignore: text for the main agent
const HINT = {
  running: "The task is running (a turn is in flight). To move it or continue it in its own worktree use action=reassign {taskId, handover} (it stops the turn, keeps the chat and worktree, and continues on the same engine unless you pass provider/model); to redirect it use action=send with delivery=interrupt.",
  cancelled: "The task was cancelled. Run it again in its own chat and worktree with action=retry {taskId, ownerApproved: true after the owner agreed}, or create a new task.",
}

export function taskActionPolicy(state: TaskActionState): TaskActionPolicy {
  switch (state.status) {
    case "running":
      return { retry: HINT.running, reassign: null, send: null }
    case "cancelled":
      return { retry: null, reassign: HINT.cancelled, send: HINT.cancelled }
    // queued, needs_input, stalled, failed, done (a finished task may be opened again, on another engine too)
    default:
      return { retry: null, reassign: null, send: null }
  }
}

/** The actions monitor / get show: what is accepted now, and the reason for what is not. */
export function describeTaskActions(state: TaskActionState): { accepts: string[]; refused: Record<string, string> } {
  const policy = taskActionPolicy(state)
  const accepts: string[] = []
  const refused: Record<string, string> = {}
  for (const action of ["retry", "reassign", "send"] as const) {
    const reason = policy[action]
    if (reason === null) accepts.push(action)
    else refused[action] = reason
  }
  return { accepts, refused }
}
