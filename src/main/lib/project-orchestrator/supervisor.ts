/**
 * The supervisor's rules (a tick of the runner's stall sweep): what is worth the main agent's attention without
 * waiting for a task event. Pure: the runner passes a snapshot and gets findings back; each finding has a stable key,
 * so the inbox coalesces repeats and the runner re-tells the same one only after a long time. Never a flood: informational
 * findings (`decision: false`) cost no turn.
 */
import { TASK_UPDATE_PREFIX } from "./brief"

export const SUPERVISOR_PREFIX = `${TASK_UPDATE_PREFIX} [Supervisor]`

/** A critical-path task silent this long is worth a look (the stall watchdog marks it at 10 minutes). */
export const SILENT_CRITICAL_MS = 5 * 60_000
/** A running task is "far past its siblings" beyond this many times their median duration (and at least `SLOW_MIN_MS`). */
export const SLOW_FACTOR = 3
export const SLOW_MIN_MS = 30 * 60_000
export const SLOW_MIN_SAMPLES = 3
/** The same finding is told again after this long, if still true. */
export const SUPERVISOR_RENOTIFY_MS = 30 * 60_000

export interface SupervisedTask {
  id: string
  title: string
  provider: string
  status: "queued" | "running" | "stalled" | "needs_input"
  startedAt: number | null
  /** Newest sign of life: its own events or its children's. */
  lastActivityAt: number | null
  /** Tasks (queued) waiting behind it, directly or not. */
  downstream: number
  /** The turn waits for an answer, or is silent by design (a background job): never "silent". */
  quiet: boolean
}

export interface SupervisorSnapshot {
  now: number
  tasks: readonly SupervisedTask[]
  /** How long the finished tasks of the project took (ms). */
  finishedDurationsMs: readonly number[]
  /** Providers whose usage limit is reached now, with the time it lifts when known. */
  limitedProviders: ReadonlyMap<string, number | null>
  /** Questions that just went to the owner because the main agent did not act in time. */
  escalated: ReadonlyArray<{ taskId: string; title: string; question: string }>
  /** Findings already told: key → when. */
  notified: ReadonlyMap<string, number>
}

export interface SupervisorFinding {
  key: string
  text: string
  /** True: worth a turn of the main agent. False: a fact it reads with its next turn. */
  decision: boolean
}

export function median(values: readonly number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000))

export function superviseProject(snapshot: SupervisorSnapshot): SupervisorFinding[] {
  const { now } = snapshot
  const found: SupervisorFinding[] = []
  const fresh = (key: string) => {
    const last = snapshot.notified.get(key)
    return last === undefined || now - last >= SUPERVISOR_RENOTIFY_MS
  }

  for (const item of snapshot.escalated) {
    found.push({
      key: `escalated:${item.taskId}`, decision: false,
      // i18n-ignore: text for the main agent
      text: `${SUPERVISOR_PREFIX} You did not answer the question of "${item.title}" (${item.taskId}) in time, so it went to the owner: ${item.question}`,
    })
  }

  const siblings = median(snapshot.finishedDurationsMs)
  for (const task of snapshot.tasks) {
    if (task.status !== "running" || task.quiet) continue
    const silentMs = task.lastActivityAt === null ? 0 : now - task.lastActivityAt
    if (task.downstream > 0 && silentMs >= SILENT_CRITICAL_MS) {
      found.push({
        key: `silent:${task.id}`, decision: true,
        // i18n-ignore: text for the main agent
        text: `${SUPERVISOR_PREFIX} "${task.title}" (${task.id}, ${task.provider}) is on the critical path (${task.downstream} task(s) wait behind it) and has been silent for ${minutes(silentMs)} min. ` +
          "Look at it (project_tasks action=get, monitor); if it is stuck, send it a correction, or reassign it to another engine.",
      })
    }
    if (task.startedAt !== null && siblings !== null && snapshot.finishedDurationsMs.length >= SLOW_MIN_SAMPLES) {
      const age = now - task.startedAt
      if (age >= Math.max(SLOW_MIN_MS, siblings * SLOW_FACTOR)) {
        found.push({
          key: `slow:${task.id}`, decision: false,
          // i18n-ignore: text for the main agent
          text: `${SUPERVISOR_PREFIX} "${task.title}" (${task.id}, ${task.provider}) has run ${minutes(age)} min; the finished tasks of this project took ${minutes(siblings)} min at the median. ` +
            "Check that it is on course (project_tasks action=get); reassign it if it is not.",
        })
      }
    }
  }

  const byProvider = new Map<string, SupervisedTask[]>()
  for (const task of snapshot.tasks) {
    if (task.status === "needs_input" || !snapshot.limitedProviders.has(task.provider)) continue
    byProvider.set(task.provider, [...(byProvider.get(task.provider) ?? []), task])
  }
  for (const [provider, tasks] of byProvider) {
    const names = tasks.slice(0, 6).map((task) => `"${task.title}" (${task.id}, ${task.status})`).join(", ")
    found.push({
      key: `limited:${provider}`, decision: true,
      // i18n-ignore: text for the main agent
      text: `${SUPERVISOR_PREFIX} ${provider} hit its usage limit while ${tasks.length} task(s) are on it: ${names}${tasks.length > 6 ? " and more" : ""}. ` +
        "Move them: project_tasks action=reassign {taskId, provider, model} (action=providers lists the engines that are free now).",
    })
  }

  return found.filter((finding) => fresh(finding.key))
}
