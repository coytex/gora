/**
 * The QuestionBroker: every question a task agent asks (AskUserQuestion, an ACP agent's choice, a child's, a blocked
 * report) is stored first, then routed by hard rules (question-risk.ts): the owner's own questions go to the owner,
 * everything else to the project's main agent with a deadline, and the owner when it passes. The owner can always
 * answer from the card; the first answer wins. A question whose run is gone is orphaned: an answer to it is sent to
 * the task as a message. The decision log (answered questions with the rationale) is searchable.
 */
import type { AgentOrigin } from "../../../shared/agent-origin"
import { respondToolApproval, setQuestionHooks } from "../engines/claude/approvals"
import { tm } from "../i18n"
import { getDatabase, projectTasks } from "../db"
import { eq } from "drizzle-orm"
import { findTaskForRun } from "./execution-view"
import { formatTaskUpdate } from "./brief"
import { getTask } from "./repository"
import { getQuestionDeadlineMinutes, getQuestionRouting, isPlanModeExit, questionRoutingContextLine, routeQuestion, type QuestionRouting } from "./question-risk"
import {
  cancelTaskQuestions, getQuestion, getQuestionByToolUse, insertQuestion, listDueQuestions, listPendingQuestions, markQuestionEscalated, rescheduleQuestionDeadline,
  markQuestionsOrphaned, cancelOrphanedQuestions, answerClosedQuestion, reopenClosedQuestion, orphanQuestion, reopenQuestion, settleQuestion, UNANSWERED_STATES,
  type OwnerQuestionPayload, type QuestionSource, type StoredQuestion, type TaskQuestion,
} from "./question-store"

/** How long the main agent has to act on a question before it goes to the owner. */
export const DEFAULT_MAIN_DEADLINE_MS = 10 * 60_000

export interface BrokerHost {
  /** Put a row in the main agent's inbox (a turn when `decision`, else a line told with its next turn). */
  enqueueForMain(orchestratorChatId: string, row: { kind: "question" | "supervisor"; text: string; decision: boolean; taskId: string; questionId?: string; dedupeKey?: string }): void
  /** A message for the task agent (delivered after its turn; starts the task when it is idle). */
  sendToTask(taskId: string, text: string, origin: AgentOrigin): Promise<unknown>
  /** The task's status line changed (questions are part of it): refresh the UI. */
  taskChanged(taskId: string): void
  /** A line in the project's main chat that the owner reads. */
  postStatus(orchestratorChatId: string, text: string): void
}

export interface LiveAnswer {
  approved: boolean
  message?: string
  updatedInput?: unknown
}

export interface BrokerOptions {
  now?: () => number
  mainDeadlineMs?: (orchestratorChatId?: string) => number
  routing?: (orchestratorChatId: string) => QuestionRouting
  /** Resolve the question the engine is waiting on; false when nothing waits (the turn is gone). */
  respondLive?: (toolUseId: string, answer: LiveAnswer) => boolean
}

const MAIN_ORIGIN: AgentOrigin = { kind: "agent", from: "main chat", status: "info" }

/** The question-id → text form the main agent reads. */
export function describeQuestions(questions: readonly StoredQuestion[]): string {
  return questions.map((item, index) => {
    const options = (item.options ?? []).map((option) => option.description ? `${option.label} (${option.description})` : option.label)
    return `${questions.length > 1 ? `${index + 1}. ` : ""}${item.question}${options.length ? ` Options: ${options.join(" | ")}.` : ""}`
  }).join("\n")
}

/** The answers as the agent's `AskUserQuestion` result wants them: question text → answer text. */
export function answersFromText(questions: readonly StoredQuestion[], input: { answers?: Record<string, string>; text?: string }): Record<string, string> | null {
  if (input.answers && Object.keys(input.answers).length) {
    const known = new Map(questions.map((item) => [item.question, item.question]))
    const result: Record<string, string> = {}
    for (const [key, value] of Object.entries(input.answers)) {
      // A key may be the question's text, its header or its number (1-based).
      const byNumber = /^\d+$/.test(key) ? questions[Number(key) - 1]?.question : undefined
      const byHeader = questions.find((item) => item.header === key)?.question
      const target = known.get(key) ?? byHeader ?? byNumber ?? key
      const owner = questions.find((item) => item.question === target)
      result[target] = owner ? matchOption(owner, String(value)) : String(value)
    }
    return result
  }
  const text = input.text?.trim()
  if (!text || !questions.length) return null
  // One free-text answer answers the first question (several questions need `answers`); an option named loosely is the option.
  return { [questions[0]!.question]: matchOption(questions[0]!, text) }
}

const APPROVAL_ONLY = /^(?:approve[ds]?|approval|yes|ok(?:ay)?|go ahead|proceed|accepted?|да|одобря\p{L}*|одобрен\p{L}*|утверд\p{L}*|согласен|согласна)[\s.!]*$/iu // i18n-ignore: pattern over agent text, not UI

/**
 * An answer that names one of the offered options (exactly, by its number, or by an unambiguous label prefix of at least
 * three letters) becomes that option's label, so the agent's permission request can select it. A bare approval word picks
 * the «Yes…» option only for a plan-mode exit. Anything else (a qualified answer such as «ok, but only on staging») stays
 * the lead's own words, untouched.
 */
export function matchOption(question: StoredQuestion, text: string): string {
  const labels = (question.options ?? []).map((option) => option.label)
  if (!labels.length) return text
  const lower = text.toLowerCase()
  const exact = labels.find((label) => label.toLowerCase() === lower)
  if (exact) return exact
  if (/^\d+$/.test(text) && labels[Number(text) - 1]) return labels[Number(text) - 1]!
  if (lower.length >= 3) {
    const starts = labels.filter((label) => label.toLowerCase().startsWith(lower))
    if (starts.length === 1) return starts[0]!
  }
  if (APPROVAL_ONLY.test(text) && isPlanModeExit([{ question: question.question, header: question.header, options: question.options }])) {
    const yes = labels.filter((label) => /^(yes|да)\b/i.test(label)) // i18n-ignore: pattern over option labels, not UI
    if (yes.length) return yes[0]!
  }
  return text
}

function answerText(answers: Record<string, string>): string {
  return Object.entries(answers).map(([question, answer]) => `${question} → ${answer}`).join("\n")
}

export interface AnswerInput {
  questionId: string
  by: "main" | "owner"
  answers?: Record<string, string>
  text?: string
  rationale?: string
}

export type AnswerResult =
  | { ok: true; delivered: "live" | "message" | "message_closed"; question: TaskQuestion }
  | { ok: false; error: string; question?: TaskQuestion }

export class QuestionBroker {
  private host: BrokerHost | null = null
  private readonly options: Required<Pick<BrokerOptions, "now" | "mainDeadlineMs" | "routing">> & Pick<BrokerOptions, "respondLive">

  constructor(options: BrokerOptions = {}) {
    this.options = {
      now: options.now ?? Date.now,
      mainDeadlineMs: options.mainDeadlineMs ?? ((chatId) => getQuestionDeadlineMinutes(chatId) * 60_000),
      routing: options.routing ?? ((chatId) => getQuestionRouting(chatId)),
      respondLive: options.respondLive,
    }
  }

  bind(host: BrokerHost): void {
    this.host = host
  }

  private readonly ownerListeners = new Set<(question: TaskQuestion) => void>()

  /** A question that is now the owner's to answer (routed to them at once, or escalated): the Telegram bot and other relays hear it here. */
  onOwnerQuestion(listener: (question: TaskQuestion) => void): () => void {
    this.ownerListeners.add(listener)
    return () => { this.ownerListeners.delete(listener) }
  }

  private notifyOwner(question: TaskQuestion | null): void {
    if (!question || question.routedTo !== "owner") return
    for (const listener of [...this.ownerListeners]) guard(() => listener(question), undefined)
  }

  /** The task a question belongs to: the task chat's sub-chat, or (a child's) the root task of its run. */
  private resolveTask(input: { subChatId?: string | null; runId?: string | null; taskId?: string | null }) {
    const db = getDatabase()
    if (input.taskId) return getTask(input.taskId)
    if (input.subChatId) {
      const row = db.select({ id: projectTasks.id }).from(projectTasks).where(eq(projectTasks.taskSubChatId, input.subChatId)).get()
      if (row) return getTask(row.id)
    }
    if (input.runId) {
      const found = findTaskForRun(input.runId)
      if (found) return getTask(found.id)
    }
    return null
  }

  /**
   * A task agent asked: store it before anything blocks, route it, and tell whoever is asked first.
   * Null when the asker is no project task (an ordinary chat): nothing is routed.
   */
  open(input: {
    subChatId?: string | null
    runId?: string | null
    rootRunId?: string | null
    taskId?: string | null
    toolUseId?: string | null
    source: QuestionSource
    questions: StoredQuestion[]
    declared?: { risk?: unknown; default?: string | null }
  }): TaskQuestion | null {
    const task = this.resolveTask(input)
    if (!task) return null
    // The same call asked again (a resent card): one row. A blocked report sent twice with the same words: one row too.
    if (input.toolUseId) {
      const existing = getQuestionByToolUse(input.toolUseId, input.subChatId ?? undefined)
      if (existing && UNANSWERED_STATES.includes(existing.state) && existing.taskId === task.id) return existing
    } else if (input.source === "report") {
      const asked = JSON.stringify(input.questions)
      const same = listPendingQuestions({ taskId: task.id }).find((item) => item.source === "report" && JSON.stringify(item.questions) === asked)
      if (same) return same
    }
    const now = this.options.now()
    const route = routeQuestion(input.questions, { routing: this.options.routing(task.orchestratorChatId), declared: input.declared })
    const question = insertQuestion({
      taskId: task.id, projectId: task.projectId, orchestratorChatId: task.orchestratorChatId,
      subChatId: input.subChatId ?? task.taskSubChatId, runId: input.runId ?? null, rootRunId: input.rootRunId ?? input.runId ?? null,
      toolUseId: input.toolUseId ?? null, source: input.source, questions: input.questions,
      risk: route.risk, riskReasons: route.reasons, defaultAnswer: input.declared?.default ?? null,
      routedTo: route.to, mainDeadlineAt: now + this.options.mainDeadlineMs(task.orchestratorChatId), now,
    })
    this.tellMain(task.id, question)
    if (question.routedTo === "owner") {
      this.host?.postStatus(task.orchestratorChatId, tm("srvMisc.orchestrator.questionForOwner", { title: task.title, question: oneLine(describeQuestions(question.questions), 300) }))
    }
    this.host?.taskChanged(task.id)
    this.notifyOwner(question)
    return question
  }

  private tellMain(taskId: string, question: TaskQuestion, reminder = false): void {
    const task = getTask(taskId)
    if (!task || !this.host) return
    const toOwner = question.routedTo === "owner"
    const routing = this.options.routing(question.orchestratorChatId)
    const autonomous = routing === "autonomous" && !toOwner
    // i18n-ignore: text for the main agent
    const lines = [
      `Question ${question.id} from this task's ${question.source === "child" ? "subagent" : "agent"}${question.source === "report" ? " (in its report)" : ""}:`,
      describeQuestions(question.questions),
      autonomous
        ? `${reminder ? "REMINDER, still unanswered: " : ""}${questionRoutingContextLine(routing)} Answer this one now with project_tasks action=answer {questionId: "${question.id}", text or answers, rationale} (action=questions with query searches earlier decisions)` +
          `${question.riskReasons.length ? `; the rules flagged it (${question.riskReasons.join(", ")}), so weigh the cost and reversibility and say why in the rationale` : ""}. ` +
          `Only if it needs something you physically cannot supply (a password, credential, 2FA code, access the owner must enter) call action=ask_owner. ` +
          `If you do nothing you are reminded again in ${Math.round(this.options.mainDeadlineMs(task.orchestratorChatId) / 60_000)} minutes; it never goes to the owner by itself.`
        : toOwner
        ? `It is the owner's to answer (${question.riskReasons.join(", ") || "owner policy"}): the owner has been shown the question. Do not answer it. You may add context for the owner in your next message.`
        : `Answer it yourself with project_tasks action=answer {questionId: "${question.id}", text or answers, rationale} if it is a technical, reversible or tiny-cost decision (action=questions with query searches earlier decisions). ` +
          `If it is irreversible, spends money, publishes, needs the owner's preference or you are not sure, call action=ask_owner {questionId, question, whyBlocking} with ONE concrete question, then ask the owner in your reply. ` +
          `If you do nothing, it goes to the owner in ${Math.round(this.options.mainDeadlineMs(task.orchestratorChatId) / 60_000)} minutes.`,
    ]
    if (!autonomous) lines.splice(1, 0, questionRoutingContextLine(routing))
    if (question.defaultAnswer) lines.push(`The agent's safe default: ${question.defaultAnswer}`)
    if (question.source !== "ask_user" && question.source !== "acp_permission") lines.push("The agent keeps working on the parts that do not depend on this answer.")
    this.host.enqueueForMain(question.orchestratorChatId, {
      kind: "question",
      text: formatTaskUpdate({ ...task, status: "needs_input", report: null, lastError: null, note: lines.join("\n") }),
      decision: !toOwner, taskId, questionId: question.id,
      ...(reminder ? { dedupeKey: `question-reminder:${question.id}` } : {}),
    })
  }

  /** Resolve a question. The first answer wins; an answer to a question nothing waits on goes to the task as a message. */
  async answer(input: AnswerInput): Promise<AnswerResult> {
    const question = getQuestion(input.questionId)
    if (!question) return { ok: false, error: "Question not found." }
    if (question.state === "cancelled") {
      // Closed meanwhile (the turn moved on, the task finished, a restart): the decision is not lost, it goes to the task as a plain message.
      const answers = answersFromText(question.questions, input)
      if (!answers) return { ok: false, error: "answer needs text (one question) or answers {question: answer}.", question }
      // i18n-ignore: message for the task agent
      const text = `Answer to a question that was already closed${input.by === "main" ? " (from the project's main chat)" : " (from the owner)"}:\n${describeQuestions(question.questions)}\nAnswer: ${answerText(answers)}${input.rationale?.trim() ? `\nWhy: ${input.rationale.trim()}` : ""}`
      if (!this.host) return { ok: false, error: "The question was closed and no task host is available to deliver the answer.", question }
      if (!answerClosedQuestion(question.id, { answer: { answers }, answeredBy: input.by, rationale: input.rationale ?? null, now: this.options.now() })) {
        return { ok: false, error: "Someone answered this question a moment ago.", question: getQuestion(question.id) ?? question }
      }
      try {
        await this.host.sendToTask(question.taskId, text, input.by === "main" ? MAIN_ORIGIN : { kind: "agent", from: "owner", status: "info" })
      } catch (error) {
        reopenClosedQuestion(question.id)
        return { ok: false, error: `The question was closed and the answer could not be sent as a message: ${error instanceof Error ? error.message : String(error)}`, question }
      }
      this.host.taskChanged(question.taskId)
      return { ok: true, delivered: "message_closed", question: getQuestion(question.id) ?? question }
    }
    if (!UNANSWERED_STATES.includes(question.state)) {
      return { ok: false, error: `The question is already ${question.state}${question.answeredBy ? ` (by ${question.answeredBy})` : ""}.`, question }
    }
    // The hard rules and the owner's policy are code, not advice: the main agent does not answer what they gave to the owner
    // until it has put the question to them (ask_owner) and relays their words.
    if (input.by === "main" && question.routedTo === "owner" && question.riskReasons.length > 0 && !question.ownerQuestion) {
      return {
        ok: false, question,
        // i18n-ignore: text for the main agent
        error: `This question is the owner's (${question.riskReasons.join(", ")}). Put it to them with action=ask_owner {questionId, question, whyBlocking}, ask them in your reply, and answer with their words once they reply. Do not decide it yourself.`,
      }
    }
    // In «decides everything itself» every decision is logged with its why (the owner reads the log afterwards).
    if (input.by === "main" && !input.rationale?.trim() && this.options.routing(question.orchestratorChatId) === "autonomous") {
      return { ok: false, question, error: "In autonomous mode every answer needs a one-line rationale: call action=answer again with rationale (it goes to the decision log)." }
    }
    const answers = answersFromText(question.questions, input)
    if (!answers) return { ok: false, error: "answer needs text (one question) or answers {question: answer}.", question }
    const now = this.options.now()
    if (!settleQuestion(question.id, { state: "answered", answer: { answers }, answeredBy: input.by, rationale: input.rationale ?? null, now })) {
      return { ok: false, error: "Someone answered this question a moment ago.", question: getQuestion(question.id) ?? question }
    }
    const settled = getQuestion(question.id) ?? question
    const live = question.toolUseId && this.options.respondLive
      ? this.options.respondLive(question.toolUseId, { approved: true, updatedInput: { questions: question.questions, answers } })
      : false
    if (live) {
      this.host?.taskChanged(question.taskId)
      return { ok: true, delivered: "live", question: settled }
    }
    // Nothing waits on it any more: the answer reaches the task as its next message.
    // i18n-ignore: message for the task agent
    const text = `Answer to your earlier question${input.by === "main" ? " from the project's main chat" : " from the owner"} (your turn had ended, so it comes as a message):\n${describeQuestions(question.questions)}\nAnswer: ${answerText(answers)}${input.rationale ? `\nWhy: ${input.rationale}` : ""}\nContinue the task with this answer.`
    try {
      await this.host?.sendToTask(question.taskId, text, input.by === "main" ? MAIN_ORIGIN : { kind: "agent", from: "owner", status: "info" })
    } catch (error) {
      reopenQuestion(question.id)
      return { ok: false, error: `The answer could not be delivered: ${error instanceof Error ? error.message : String(error)}`, question: getQuestion(question.id) ?? question }
    }
    this.host?.taskChanged(question.taskId)
    return { ok: true, delivered: "message", question: settled }
  }

  /** The main agent hands a question to the owner: one concrete question and why it blocks. */
  escalate(input: { questionId: string; question: string; whyBlocking?: string; options?: string[] }): { ok: true; question: TaskQuestion } | { ok: false; error: string } {
    const question = getQuestion(input.questionId)
    if (!question) return { ok: false, error: "Question not found." }
    if (!UNANSWERED_STATES.includes(question.state)) return { ok: false, error: `The question is already ${question.state}.` }
    const payload: OwnerQuestionPayload = { question: input.question.trim(), ...(input.whyBlocking ? { whyBlocking: input.whyBlocking.trim() } : {}), ...(input.options?.length ? { options: input.options } : {}) }
    if (!payload.question) return { ok: false, error: "ask_owner needs the one question to put to the owner." }
    markQuestionEscalated(question.id, payload, this.options.now())
    this.host?.taskChanged(question.taskId)
    this.notifyOwner(getQuestion(question.id))
    return { ok: true, question: getQuestion(question.id)! }
  }

  /**
   * The engine's side of a question ended without the broker: the owner answered from the card, skipped it, it timed
   * out or the turn was cancelled. Whatever already settled the row wins.
   */
  closed(input: { toolUseId: string; subChatId?: string; outcome: "answered" | "skipped" | "expired-stop" | "expired-continue" | "cancelled"; decision?: LiveAnswer }): void {
    const question = getQuestionByToolUse(input.toolUseId, input.subChatId)
    if (!question || !UNANSWERED_STATES.includes(question.state)) return
    const now = this.options.now()
    if (input.outcome === "answered") {
      const answers = (input.decision?.updatedInput as { answers?: unknown } | undefined)?.answers
      settleQuestion(question.id, { state: "answered", answer: { answers: answers ?? null }, answeredBy: "owner", now })
    } else if (input.outcome === "skipped") {
      settleQuestion(question.id, { state: "cancelled", answeredBy: "owner", rationale: input.decision?.message ?? null, now })
    } else if (input.outcome === "expired-continue") {
      settleQuestion(question.id, { state: "cancelled", answeredBy: "timeout", now })
    } else {
      // The turn ended with the question open (or was cancelled): it can still be answered, as a message.
      orphanQuestion(question.id)
    }
    this.host?.taskChanged(question.taskId)
  }

  /** A task's run ended or was replaced: the questions it held cannot be answered live any more. */
  orphanRun(filter: { subChatId?: string; runId?: string; taskId?: string }): number {
    return guard(() => {
      const count = markQuestionsOrphaned(filter)
      if (count && filter.taskId) this.host?.taskChanged(filter.taskId)
      return count
    }, 0)
  }

  /** A new turn of the task began: questions its earlier turn left hanging are moot. */
  supersedeOrphans(taskId: string): void {
    guard(() => { if (cancelOrphanedQuestions(taskId, this.options.now()) > 0) this.host?.taskChanged(taskId) }, undefined)
  }

  /** The task is over (finished, cancelled): its open questions are moot. */
  closeTask(taskId: string): void {
    guard(() => { if (cancelTaskQuestions(taskId, this.options.now()) > 0) this.host?.taskChanged(taskId) }, undefined)
  }

  /** Questions routed to the main agent whose deadline passed go to the owner (in autonomous mode the main agent is reminded instead). Returns what was escalated. */
  expireDue(): TaskQuestion[] {
    return guard(() => this.escalateDue(), [])
  }

  private escalateDue(): TaskQuestion[] {
    const escalated: TaskQuestion[] = []
    const now = this.options.now()
    for (const question of listDueQuestions(now)) {
      // «Decides everything itself»: the owner is never the fallback, the main agent is woken again with a fresh deadline.
      if (this.options.routing(question.orchestratorChatId) === "autonomous") {
        if (rescheduleQuestionDeadline(question.id, now + this.options.mainDeadlineMs(question.orchestratorChatId))) this.tellMain(question.taskId, getQuestion(question.id) ?? question, true)
        continue
      }
      if (!markQuestionEscalated(question.id, null, now)) continue
      const fresh = getQuestion(question.id)!
      const task = getTask(fresh.taskId)
      escalated.push(fresh)
      if (task) {
        this.notifyOwner(fresh)
        this.host?.postStatus(task.orchestratorChatId, tm("srvMisc.orchestrator.questionEscalated", { title: task.title, question: oneLine(describeQuestions(fresh.questions), 300) }))
        this.host?.taskChanged(task.id)
      }
    }
    return escalated
  }

  pending(filter: { orchestratorChatId?: string; taskId?: string }): TaskQuestion[] {
    return guard(() => listPendingQuestions(filter), [])
  }

  /** The question a task's tool call asked, for the chunk the runner sees. */
  byToolUse(toolUseId: string, subChatId?: string): TaskQuestion | null {
    return guard(() => getQuestionByToolUse(toolUseId, subChatId), null)
  }

}

/** The lifecycle calls the runner makes never break a task: a question store that fails is logged and skipped. */
function guard<T>(work: () => T, fallback: T): T {
  try {
    return work()
  } catch (error) {
    console.warn("[question-broker]", error instanceof Error ? error.message : error)
    return fallback
  }
}

function oneLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim()
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line
}

/** The shape the engines pass (`ask-user-question` questions) read as stored questions; anything else is dropped. */
export function normalizeQuestions(raw: unknown): StoredQuestion[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item): StoredQuestion[] => {
    const entry = item as { question?: unknown; header?: unknown; options?: unknown; multiSelect?: unknown } | null
    if (!entry || typeof entry.question !== "string" || !entry.question.trim()) return []
    const options = Array.isArray(entry.options)
      ? entry.options.flatMap((option): Array<{ label: string; description?: string }> => {
          const o = option as { label?: unknown; description?: unknown } | null
          return o && typeof o.label === "string" ? [{ label: o.label, ...(typeof o.description === "string" && o.description ? { description: o.description } : {}) }] : []
        })
      : []
    return [{ question: entry.question, ...(typeof entry.header === "string" ? { header: entry.header } : {}), ...(options.length ? { options } : {}), ...(entry.multiSelect === true ? { multiSelect: true } : {}) }]
  })
}

export const questionBroker = new QuestionBroker({
  respondLive: (toolUseId, answer) => respondToolApproval({ toolUseId, ...answer }),
})

/** Connect the engines' question round trip (engines/claude/approvals.ts) to a broker. */
export function installQuestionHooks(broker: QuestionBroker): void {
  setQuestionHooks({
    opened: (question) => {
      const questions = normalizeQuestions(question.questions)
      if (!questions.length) return false
      return broker.open({
        subChatId: question.subChatId, runId: question.runId, rootRunId: question.rootRunId, toolUseId: question.toolUseId,
        source: question.source, questions, declared: question.declared,
      }) !== null
    },
    closed: (question) => broker.closed(question),
  })
}

installQuestionHooks(questionBroker)
