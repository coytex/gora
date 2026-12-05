/**
 * Durable waiting (task lifecycle). A task that has to wait for something long (other tasks, a background run, a
 * delay) says so with `task_report {status: "waiting", wake: {...}}`, or ends its turn with a ScheduleWakeup call.
 * The turn ends, the task is parked (`needs_input`, never `done`, so nothing that depends on it starts and nothing is
 * merged), and Gora wakes it with a message when a wake condition holds. The record lives in the profile database.
 * Pure helpers: the runner owns the I/O.
 */
import { DURABLE_WAIT_MAX_MS, type TaskWaiting, type TaskWakeConditions } from "./attention-marks"
import type { TaskReport } from "./types"

/** The shortest and longest a ScheduleWakeup delay is taken as. */
export const WAKEUP_MIN_MS = 60_000
/** An untilPid wake is believed only after this long (a sandbox pid looks exited at once). */
export const PID_WAKE_MIN_MS = 120_000

/** The message of Gora's one automatic nudge after a turn that ended without task_report (model-facing). */
// i18n-ignore: text for the agent
export const NO_REPORT_NUDGE =
  "[Gora] Your turn ended without a task_report, so the task is not finished. If the work is done, call task_report now (status completed, partial or blocked). " +
  "If you are waiting for something (other tasks, a long background run, a delay), call task_report with status \"waiting\" and wake: {tasks: [task ids that must report done], afterMinutes, untilFile, untilPid}: Gora wakes you with a message when it holds. " +
  "Do not end a turn with ScheduleWakeup or a plain \"I am waiting\" line instead."

const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000))

/** The durable record a `waiting` report declares. */
export function waitingFromReport(report: Pick<TaskReport, "summary" | "wake">, now: number): TaskWaiting {
  const wake: TaskWakeConditions = {}
  const input = report.wake
  if (input?.tasks?.length) wake.tasks = [...new Set(input.tasks)].slice(0, 50)
  if (input?.afterMinutes) wake.at = now + Math.min(input.afterMinutes * 60_000, DURABLE_WAIT_MAX_MS)
  if (input?.untilFile) wake.untilFile = input.untilFile
  if (input?.untilPid) wake.untilPid = input.untilPid
  // No condition at all, or only slow ones: it is woken at the latest after the cap, to decide what to do.
  const until = Math.min(wake.at ?? now + DURABLE_WAIT_MAX_MS, now + DURABLE_WAIT_MAX_MS)
  return { reason: report.summary.trim().slice(0, 300), until, durable: true, since: now, ...(Object.keys(wake).length ? { wake } : {}) }
}

/** The durable record of a turn that ended on a ScheduleWakeup call. */
export function waitingFromWakeup(wakeup: { delayMs: number; reason: string }, now: number): TaskWaiting {
  const delay = Math.min(Math.max(wakeup.delayMs, WAKEUP_MIN_MS), DURABLE_WAIT_MAX_MS)
  return { reason: wakeup.reason, until: now + delay, durable: true, since: now, wake: { at: now + delay } }
}

type Part = { type?: string; text?: string; toolName?: string; input?: Record<string, unknown> }

const toolNameOf = (part: Part): string | null => {
  if (part.type === "dynamic-tool") return part.toolName ?? null
  return typeof part.type === "string" && part.type.startsWith("tool-") ? part.type.slice(5) : null
}

/**
 * The ScheduleWakeup call a turn ended with: the last tool call of the newest assistant message (after the last user
 * message) is ScheduleWakeup. Later text does not matter (the agent says goodbye after it); a later tool call does.
 */
export function trailingScheduleWakeup(messages: unknown[]): { delayMs: number; reason: string } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i] as { role?: string; parts?: Part[] }
    if (message?.role === "user") return null
    if (message?.role !== "assistant" || !Array.isArray(message.parts)) continue
    let last: Part | null = null
    for (const part of message.parts) if (toolNameOf(part)) last = part
    if (!last) continue
    const name = toolNameOf(last)
    if (!name || !/ScheduleWakeup$/i.test(name)) return null
    const input = last.input ?? {}
    const seconds = Number(input.delaySeconds ?? input.delay_seconds ?? NaN)
    const delayMs = Number.isFinite(seconds) && seconds > 0
      ? seconds * 1000
      : Number.isFinite(Number(input.delayMinutes)) && Number(input.delayMinutes) > 0 ? Number(input.delayMinutes) * 60_000 : 20 * 60_000
    const reason = typeof input.reason === "string" && input.reason.trim() ? input.reason.trim().slice(0, 300) : "ScheduleWakeup"
    return { delayMs, reason }
  }
  return null
}

export interface WakeProbe {
  /** A task's status; null when it no longer exists. */
  taskStatus(taskId: string): string | null
  fileExists(path: string): boolean
  /** True while the process still runs. */
  pidAlive(pid: number): boolean
}

export type WakeDecision = { due: false } | { due: true; why: string }

/** Whether a durable wait is over, and the line the task is woken with. */
export function evaluateWake(waiting: TaskWaiting, now: number, probe: WakeProbe): WakeDecision {
  const wake = waiting.wake
  if (wake?.tasks?.length) {
    const states = wake.tasks.map((id) => ({ id, status: probe.taskStatus(id) ?? "cancelled" }))
    const ended = states.filter((item) => item.status === "failed" || item.status === "cancelled")
    if (ended.length) {
      return { due: true, why: `${ended.map((item) => `${item.id} ${item.status}`).join(", ")} ended without a result; the other tasks you waited for may still run` }
    }
    if (states.every((item) => item.status === "done")) return { due: true, why: `the tasks you waited for are done (${states.map((item) => item.id).join(", ")})` }
  }
  if (wake?.untilFile && probe.fileExists(wake.untilFile)) return { due: true, why: `the file ${wake.untilFile} exists now` }
  // Host pids only: a pid from an agent's sandbox or docker is not visible here, so a "gone" pid in the first minutes is not believed.
  if (wake?.untilPid !== undefined && now - (waiting.since ?? now) >= PID_WAKE_MIN_MS && !probe.pidAlive(wake.untilPid)) return { due: true, why: `process ${wake.untilPid} has exited` }
  if (wake?.at !== undefined && now >= wake.at) return { due: true, why: `the ${minutes(wake.at - (waiting.since ?? wake.at))} minute delay you asked for passed` }
  if (now >= waiting.until) return { due: true, why: "the longest wait (24 hours) passed without any wake condition holding" }
  return { due: false }
}

/** The message that wakes a waiting task. */
// i18n-ignore: text for the agent
export function wakeMessage(why: string, reason: string): string {
  return `[Gora] Your wait is over: ${why}. You were waiting for: ${reason || "(no reason given)"}. Continue the task from where you stopped; when finished, call task_report.`
}
