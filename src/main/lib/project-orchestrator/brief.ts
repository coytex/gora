import { isEngineAnswer } from "../../../shared/service-jobs"
import { createHash } from "node:crypto"
import type { ProjectTaskStatus } from "../db/schema"
import type { ProjectTaskView, TaskBrief, TaskReport } from "./types"

/** Marker that starts every orchestrator-bound task update message. */
export const TASK_UPDATE_PREFIX = "[Task update]"

/** Deterministic task-chat id so tool retries never create two workspaces. */
export function deterministicTaskChatId(
  orchestratorChatId: string,
  idempotencyKey: string,
): string {
  const digest = createHash("sha256")
    .update(`${orchestratorChatId}\u0000${idempotencyKey}`)
    .digest("hex")
  return `task-${digest.slice(0, 22)}`
}

function bulletList(items: string[]): string {
  return items.map((item) => `- ${item}`).join("\n")
}

/** The brief section that tells the agent where its evidence goes (a folder outside the worktree). */
export function artifactsBriefSection(dir: string): string {
  return `## Evidence\nWrite screenshots, logs, reports and anything the owner must keep to \`${dir}\` (outside your worktree, kept after it is removed). Reference the files there from task_report.`
}

/** First user message of a task chat, rendered from the structured brief. */
export function renderTaskBrief(title: string, brief: TaskBrief, scopePaths: string[], artifactsDir?: string | null): string {
  const sections: string[] = [`# ${title}`, "", `## Objective\n${brief.objective}`]
  if (brief.context?.trim()) sections.push(`## Context\n${brief.context.trim()}`)
  if (brief.inputFiles.length) sections.push(`## Files to read first\n${bulletList(brief.inputFiles)}`)
  if (scopePaths.length) sections.push(`## Scope (paths you may change)\n${bulletList(scopePaths)}`)
  if (brief.constraints.length) sections.push(`## Constraints\n${bulletList(brief.constraints)}`)
  if (brief.successCriteria.length) {
    sections.push(`## Success criteria\n${bulletList(brief.successCriteria)}`)
  }
  if (brief.expectedOutput?.trim()) {
    sections.push(`## Expected output\n${brief.expectedOutput.trim()}`)
  }
  if (artifactsDir) sections.push(artifactsBriefSection(artifactsDir))
  sections.push(
    "## Delivery\nWhen you finish (or get blocked), call the `task_report` tool once with status, summary, files changed, tests run, next steps and (when you used `verify`) the verification entries it answered with. Use subagents for parallel or exploratory work when it speeds things up.",
  )
  return sections.join("\n\n")
}

export function normalizeScopePath(path: string): string {
  return path
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "")
    .replace(/\/\*\*?$/, "")
}

/** True when one path equals or contains the other (directory prefix). */
export function scopePathsOverlap(a: string, b: string): boolean {
  const left = normalizeScopePath(a)
  const right = normalizeScopePath(b)
  if (!left || !right) return false
  if (left === right) return true
  return left.startsWith(`${right}/`) || right.startsWith(`${left}/`)
}

export function findScopeOverlaps(
  scopePaths: string[],
  activeTasks: Array<Pick<ProjectTaskView, "id" | "title" | "scopePaths">>,
): Array<{ taskId: string; title: string; paths: string[] }> {
  const overlaps: Array<{ taskId: string; title: string; paths: string[] }> = []
  for (const task of activeTasks) {
    const paths = new Set<string>()
    for (const mine of scopePaths) {
      for (const theirs of task.scopePaths) {
        if (scopePathsOverlap(mine, theirs)) paths.add(normalizeScopePath(theirs))
      }
    }
    if (paths.size > 0) overlaps.push({ taskId: task.id, title: task.title, paths: [...paths] })
  }
  return overlaps
}

/** Files touched by more than one task, for integration previews. */
export function findSharedFiles(
  filesByTask: Array<{ taskId: string; files: string[] }>,
): Array<{ file: string; taskIds: string[] }> {
  const owners = new Map<string, Set<string>>()
  for (const { taskId, files } of filesByTask) {
    for (const file of files) {
      const key = normalizeScopePath(file)
      if (!key) continue
      const set = owners.get(key) ?? new Set<string>()
      set.add(taskId)
      owners.set(key, set)
    }
  }
  return [...owners.entries()]
    .filter(([, ids]) => ids.size > 1)
    .map(([file, ids]) => ({ file, taskIds: [...ids] }))
    .sort((x, y) => x.file.localeCompare(y.file))
}

/**
 * Why a finished turn is not a result: it brought no `task_report` and nothing
 * that stands in for one. `no_report`: the agent ended without reporting and
 * changed nothing of its own. `empty_result`: the same, and its whole answer is
 * one short line (a local or ACP model that said "I'll start by…" and stopped).
 * `question_expired`: the turn ended because a question to the owner went
 * unanswered, not because the work was finished.
 */
export type UnreportedReason = "no_report" | "empty_result" | "question_expired"

/** A last message shorter than this, with no change and no report, is an empty result rather than an answer. */
export const EMPTY_RESULT_MAX_CHARS = 240

/**
 * An engine that runs through ACP (Codex, Kimi, a custom agent, a local model's wrapper): the ones whose turns end
 * with an empty or one-line answer when the model gives up. Claude Code is the exception.
 */
export function isLocalOrAcpEngine(provider: string): boolean {
  return provider !== "claude-code"
}

/**
 * Why a turn that ended cleanly without `task_report` is not finished work. Only a submitted report counts: a diff
 * (commits, even many) or a long closing message does not, because the agent may have stopped half-way (rt: «done»
 * without a report started dependents and merged WIP). The task is parked (`needs_input`), nudged once, and the lead
 * is told if that brings no report either.
 */
export function classifyUnreportedTurn(input: {
  submitted: boolean
  filesChanged: number
  assistantText: string
  mode: "plan" | "agent"
  provider: string
  questionExpired?: boolean
}): UnreportedReason | null {
  if (input.submitted) return null
  if (input.questionExpired) return "question_expired"
  // A turn without task_report is never a result, whatever it left behind: commits and a long closing message are
  // work in progress, not a finished task (they used to count, and dependents started and WIP reached the main branch).
  const length = input.assistantText.trim().length
  if (length < EMPTY_RESULT_MAX_CHARS && input.filesChanged === 0 && isLocalOrAcpEngine(input.provider)) return "empty_result"
  return "no_report"
}

/** Task status after a turn finishes, from its report and turn outcome. */
export function statusAfterTurn(input: {
  turnFailed: boolean
  report: TaskReport | null
  /** The turn ended cleanly without a result (see `classifyUnreportedTurn`): not done. */
  unreported?: UnreportedReason | null
}): ProjectTaskStatus {
  if (input.turnFailed && !input.report) return "failed"
  if (input.report?.status === "blocked" || input.report?.status === "waiting") return "needs_input"
  if (!input.report && input.unreported) return "needs_input"
  return "done"
}

const FALLBACK_TEXT_LIMIT = 4_000

/** The start of `text` up to `limit` characters, ended at a paragraph (else a line, else a sentence) boundary. */
export function cutAtParagraph(text: string, limit = FALLBACK_TEXT_LIMIT): string {
  const trimmed = text.trim()
  if (trimmed.length <= limit) return trimmed
  const head = trimmed.slice(0, limit)
  const half = limit / 2
  const paragraph = head.lastIndexOf("\n\n")
  const line = head.lastIndexOf("\n")
  const sentence = Math.max(head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? ")) + 1
  const word = head.lastIndexOf(" ")
  const end = [paragraph, line, sentence, word].find((index) => index >= half) ?? limit
  return `${head.slice(0, end).trimEnd()}\n\n[…the message continues in the task chat]`
}

/**
 * The report Gora writes when a turn ended without `task_report`. It says so
 * plainly and quotes the agent's last message (`assistantText`: the text after
 * its final tool call), so nobody takes it for the agent's own report.
 */
export function buildFallbackReport(input: {
  assistantText: string
  filesChanged: string[]
  turnFailed: boolean
  errorText?: string | null
}): TaskReport {
  const text = cutAtParagraph(input.assistantText)
  const summary =
    (input.turnFailed && input.errorText
      ? `The run failed: ${input.errorText}\n\n`
      : "") +
    (text
      ? `The agent did not call task_report. Its last message:\n\n${text}`
      : "The agent did not call task_report and left no final message.")
  return {
    // Never `completed`: Gora wrote this one, the agent did not say it is finished.
    status: input.turnFailed ? "blocked" : "partial",
    // The report schema caps a summary; a very long engine error must not make the report unsavable.
    summary: summary.slice(0, 8_000),
    filesChanged: input.filesChanged.slice(0, 500),
    tests: [],
    nextSteps: [],
    generated: true,
  }
}

const STATUS_WORDS: Record<ProjectTaskStatus, string> = {
  queued: "queued",
  running: "running",
  needs_input: "needs input",
  stalled: "stalled (no activity for 10 minutes)",
  done: "done",
  failed: "failed",
  cancelled: "cancelled",
}

/** `codex/gpt-6-luna[high]`, `claude-code/opus · effort high → claude-opus-5-5`. */
export function formatTaskEngine(task: { provider: string; model: string | null; effort?: string | null; resolvedModel?: string | null }): string {
  const model = task.model ?? null
  const resolved = task.resolvedModel?.trim() || null
  const effortShown = task.effort && !(model ?? "").endsWith(`[${task.effort}]`)
  return `${task.provider}/${model ?? "default model"}${effortShown ? ` · effort ${task.effort}` : ""}${
    resolved && resolved !== model ? ` → ran on ${resolved}` : ""
  }`
}

/**
 * Compact update the orchestrator receives when a task changes state.
 * `limit`: the task stopped on its provider's usage limit; that one line
 * replaces the generated report and the raw provider error. `earlierReport`:
 * `report` is the agent's report of an earlier turn (the current one brought
 * none, or is still running). `unreported`: what a finished turn left instead
 * of a report. `note`: one more line (what Gora did or what is needed).
 */
export function formatTaskUpdate(task: Pick<
  ProjectTaskView,
  "id" | "title" | "provider" | "model" | "status" | "report" | "lastError"
> & { effort?: string | null; resolvedModel?: string | null; limit?: string | null; earlierReport?: boolean; unreported?: string | null; note?: string | null }): string {
  const lines = [
    `${TASK_UPDATE_PREFIX} "${task.title}" (${task.id}, ${formatTaskEngine(task)}) is ${STATUS_WORDS[task.status]}.`,
  ]
  if (task.limit) {
    lines.push(task.limit)
    return lines.join("\n")
  }
  if (task.unreported) lines.push(task.unreported)
  if (task.report) {
    const label = task.earlierReport ? "Earlier report" : "Report"
    lines.push(
      `${label} (${task.report.status}${task.report.generated ? ", generated by Gora" : ""}): ${task.report.summary}`,
    )
    if (task.report.filesChanged.length) {
      lines.push(`Files changed: ${task.report.filesChanged.slice(0, 30).join(", ")}`)
    }
    if (task.report.tests.length) {
      lines.push(
        `Tests: ${task.report.tests.map((t) => `${t.command} → ${t.result}`).join("; ")}`,
      )
    }
    if (task.report.verification?.length) {
      lines.push(`Verification: ${task.report.verification.slice(0, 12).map((v) => `${v.checkId}${v.decision ? ` ${v.decision}` : ""}${v.runId ? ` (run ${v.runId})` : ""}${v.evidence ? ` log ${v.evidence}` : ""}`).join("; ")}`)
    }
    if (task.report.nextSteps.length) {
      lines.push(`Next steps: ${task.report.nextSteps.join("; ")}`)
    }
  }
  // A generated report (or what the turn left instead of one) already starts with the run's error: say it once.
  const repeated = Boolean(task.lastError && (
    (task.report?.generated && task.report.summary.includes(task.lastError)) || task.unreported?.includes(task.lastError)
  ))
  if (task.lastError && !repeated) lines.push(`Error: ${task.lastError}`)
  if (task.note) lines.push(task.note)
  return lines.join("\n")
}

/** Merge several queued updates into one orchestrator turn. */
export function combineTaskUpdates(updates: string[]): string {
  const unique = [...new Set(updates)]
  if (unique.length === 1) return unique[0]!
  return `${TASK_UPDATE_PREFIX} ${unique.length} task updates:\n\n${unique
    .map((u) => u.replace(TASK_UPDATE_PREFIX, "").trim())
    .join("\n\n")}`
}

const isToolPart = (part: { type?: string } | null | undefined): boolean =>
  typeof part?.type === "string" && (part.type.startsWith("tool-") || part.type === "dynamic-tool")

/**
 * The agent's closing words of the last turn: the text after the final tool
 * call of the newest assistant message. When that message ends on a tool call,
 * its last text block before it. Only the turn after the last user message
 * counts, so an older turn's text is never passed off as this one's.
 */
export function extractAssistantTextFromMessages(messages: unknown[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i] as { role?: string; parts?: Array<{ type?: string; text?: string }> }
    if (message?.role === "user") return ""
    if (!isEngineAnswer(message) || !Array.isArray(message.parts)) continue
    let block: string[] = []
    let last: string[] = []
    for (const part of message.parts) {
      if (isToolPart(part)) {
        if (block.length) last = block
        block = []
      } else if (part?.type === "text" && typeof part.text === "string" && part.text.trim()) {
        block.push(part.text)
      }
    }
    const text = (block.length ? block : last).join("\n").trim()
    if (text) return text
  }
  return ""
}
