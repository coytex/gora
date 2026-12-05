import { randomUUID } from "node:crypto"
import { tm } from "../i18n"
import type { EngineAdapter, EngineTurn, EngineTurnInput } from "../runs/engine"
import type { RunOutcome } from "../runs/registry"
import { isDemoMode } from "../demo"
import { getTask, getTaskByIdempotencyKey } from "./repository"
import { getTaskExecutionView } from "./execution-view"
import { getProjectToolRole } from "./tools"
import { projectTaskRunner, type TaskMessageDelivery } from "./runner"
import type { ProjectTaskView } from "./types"

/**
 * A message the lead (an agent working beside the owner) sends to a project's
 * main chat only to have it passed on to one task:
 *
 *   Сообщение от лида X. Сделай ровно одно действие и коротко ответь лиду.
 *   ДЕЙСТВИЕ: задача проекта с idempotencyKey <key> — project_tasks action=send (обычный send, без прерывания). ...
 *   <<<НАЧАЛО
 *   ...the message...
 *   КОНЕЦ>>>
 *
 * That took a 15-45 s model turn whose whole job was one tool call, with the
 * owner's own messages waiting behind it. Gora now recognises the shape and
 * delivers the text itself (`projectTaskRunner.sendToTask`), answering in the
 * chat at once. Anything that is not exactly that (a create, a cancel, a task
 * that cannot be found, a cancelled or queued one, no markers) stays an ordinary turn.
 */
export interface LeadRelay {
  taskId?: string
  idempotencyKey?: string
  message: string
  delivery: TaskMessageDelivery
}

// i18n-ignore: patterns over what agents write, not UI
const MARKER_START = /<<<\s*(?:НАЧАЛО|START|BEGIN)\s*\n/i
// i18n-ignore: patterns over what agents write, not UI
const MARKER_END = /\n\s*(?:КОНЕЦ|END)\s*>>>/i

/** The relay a prompt asks for, or null when it is not a plain "send this to that task" relay. */
export function parseLeadRelay(prompt: string): LeadRelay | null {
  const text = prompt.replace(/\r\n/g, "\n")
  // i18n-ignore: patterns over what agents write, not UI
  if (!/^\s*(?:Сообщение от лида|Message from the lead)/i.test(text)) return null
  // The action line is "ДЕЙСТВИЕ: ..." or, in the shorter form, "Сделай ровно одно: ..."; either way the line says what to do.
  // i18n-ignore: patterns over what agents write, not UI
  const action = /(?:ДЕЙСТВИЕ|ACTION|Сделай\s+ровно\s+одно(?:\s+действие)?|Do\s+exactly\s+one(?:\s+thing)?)\s*:\s*([^\n]+)/i.exec(text)?.[1]
  if (!action || !/project_tasks\s+action\s*=\s*send\b/i.test(action)) return null
  // A request for any other tool action (create, cancel, retry, integrate) is not a plain send. Words like "создай новую
  // задачу, если эта не принимает сообщения" are only the lead's fallback; that case is the model's, after a failed delivery.
  // i18n-ignore: patterns over what agents write, not UI
  if (/action\s*=\s*(?:create|cancel|retry|integrate|list|get|update)\b/i.test(action.replace(/project_tasks\s+action\s*=\s*send/i, ""))) return null
  const start = MARKER_START.exec(text)
  if (!start) return null
  const afterStart = text.slice(start.index + start[0].length)
  const end = MARKER_END.exec("\n" + afterStart)
  if (!end) return null
  const message = ("\n" + afterStart).slice(1, end.index).trim()
  if (!message) return null
  const key = /idempotencyKey[\s:=`"']+([A-Za-z0-9][A-Za-z0-9._:-]{0,199})/i.exec(action)?.[1]
  const id = /\btaskId[\s:=`"']+([A-Za-z0-9_-]{6,64})/i.exec(action)?.[1]
  if (!key && !id) return null
  // i18n-ignore: patterns over what agents write, not UI
  const interrupt = /с\s+прерыванием|interrupt(?!ion)|прерви\b/i.test(action) && !/без\s+прерывани|after_turn|не\s+прерыва/i.test(action)
  return { ...(id ? { taskId: id } : {}), ...(key ? { idempotencyKey: key } : {}), message, delivery: interrupt ? "interrupt" : "after_turn" }
}

/** The relay of this prompt when it is addressed to a task of this project chat; null otherwise (an ordinary turn). */
export function planLeadRelay(chatId: string, prompt: string): (LeadRelay & { task: ProjectTaskView }) | null {
  if (isDemoMode()) return null
  const relay = parseLeadRelay(prompt)
  if (!relay) return null
  try {
    if (getProjectToolRole(chatId) !== "orchestrator") return null
    const task = relay.taskId ? getTask(relay.taskId) : getTaskByIdempotencyKey(chatId, relay.idempotencyKey!)
    // A cancelled task takes no message; a queued one may be held back by a prerequisite, and then the send is refused:
    // both are for the model, which can create a new task as the lead asked.
    if (!task || task.orchestratorChatId !== chatId || task.status === "cancelled" || task.status === "queued") return null
    return { ...relay, task }
  } catch {
    return null
  }
}

/** The newest active run of the task; null when none is visible (yet). */
function currentRunId(taskId: string): string | null {
  try {
    const task = getTask(taskId)
    if (!task) return null
    const ids = getTaskExecutionView(task).execution.activeRunIds
    return ids.length ? ids[ids.length - 1] : null
  } catch {
    return null
  }
}

/** Deliver the message and say so; the text the chat shows as the answer. */
export async function deliverLeadRelay(relay: LeadRelay & { task: ProjectTaskView }): Promise<{ ok: boolean; text: string }> {
  const title = relay.task.title
  try {
    const before = getTask(relay.task.id)
    const wasRunning = before?.status === "running" || before?.status === "stalled"
    await projectTaskRunner.sendToTask(relay.task.id, relay.message, relay.delivery, { kind: "agent", from: "lead", status: "info" })
    const how = wasRunning
      ? relay.delivery === "interrupt" ? tm("srvMisc.orchestrator.deliveredInterrupt") : tm("srvMisc.orchestrator.deliveredAfterStep")
      : tm("srvMisc.orchestrator.deliveredContinues")
    // The lead asks for "send done, the task's runId": say which run carries the message (the one in flight, or the one the send started).
    const runId = currentRunId(relay.task.id)
    return { ok: true, text: tm("srvMisc.orchestrator.delivered", { title, how }) + (runId ? " " + tm("srvMisc.orchestrator.deliveredRun", { runId }) : "") }
  } catch (error) {
    return { ok: false, text: tm("srvMisc.orchestrator.notDelivered", { title, reason: error instanceof Error ? error.message : String(error) }) }
  }
}

/**
 * The engine adapter of a run that is only a relay: the same provider and
 * bookkeeping as the turn the lead asked for (the user message is persisted,
 * the run is deduplicated by its client message id), but no provider call and
 * no availability check, so a delivery works while the main chat's engine is
 * busy or at its usage limit.
 */
export function leadRelayAdapter<I extends EngineTurnInput, P>(adapter: EngineAdapter<I, P>, relay: LeadRelay & { task: ProjectTaskView }): EngineAdapter<I, P> {
  return {
    ...adapter,
    async prepare() { return {} as P },
    async run(turn: EngineTurn<I, P>): Promise<RunOutcome> {
      const delivered = await deliverLeadRelay(relay)
      const id = randomUUID()
      const sink = turn.run.sink
      sink.emit({ type: "start", messageId: id } as never)
      sink.emit({ type: "text-start", id: "relay" } as never)
      sink.emit({ type: "text-delta", id: "relay", delta: delivered.text } as never)
      sink.emit({ type: "text-end", id: "relay" } as never)
      await turn.saveAssistantMessage(
        { id, role: "assistant", parts: [{ type: "text", text: delivered.text }], metadata: { provider: turn.provider, gora: "relay" } },
        { successful: false },
      )
      return { status: "completed", finishChunk: { type: "finish" } as never }
    },
  }
}
