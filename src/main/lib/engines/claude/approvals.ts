/**
 * Claude tool permissions: plan-mode restrictions and the AskUserQuestion
 * round trip (the renderer answers through `claude.respondToolApproval`).
 */
import { devServerCapRefusal } from "../../agent-processes/tools"
import { captureInDecision } from "../../secrets/safety-net"
import type { UIMessageChunk } from "../../claude/types"
import { describeChildMessages, takeChildMessages } from "../../subagents/child-mailbox"
import { ASK_USER_CONTINUE_MESSAGE, ASK_USER_STOP_MESSAGE, getAskUserWait, type AskUserWait } from "../../runs/ask-user-wait"

export interface ToolApprovalDecision {
  approved: boolean
  message?: string
  updatedInput?: unknown
}

const pendingToolApprovals = new Map<string, { subChatId: string; resolve: (decision: ToolApprovalDecision) => void }>()

/** Where a question came from (the broker's `source`, project-orchestrator/question-store.ts). */
export type QuestionOrigin = "ask_user" | "acp_permission" | "child" | "api_agent"

/**
 * The QuestionBroker's view of a question the engine is waiting on (project-orchestrator/question-broker.ts sets it).
 * `opened` runs before the card is shown (the question is stored before anything blocks); `closed` when the engine's
 * wait ended some other way than the broker's own answer.
 */
export interface QuestionHooks {
  /** True when the broker took the question (a project task's or its child's); false: nobody routes it. */
  opened(question: { subChatId: string; toolUseId: string; questions: unknown; source: QuestionOrigin; runId?: string | null; rootRunId?: string | null; declared?: { risk?: unknown; default?: string | null } }): boolean
  closed(question: { toolUseId: string; subChatId: string; outcome: "answered" | "skipped" | "expired-stop" | "expired-continue" | "cancelled"; decision?: ToolApprovalDecision }): void
}

let questionHooks: QuestionHooks | null = null
export function setQuestionHooks(hooks: QuestionHooks | null): void {
  questionHooks = hooks
}
function notifyClosed(...args: Parameters<QuestionHooks["closed"]>): void {
  try { questionHooks?.closed(...args) } catch (error) { console.warn("[approvals] question hook failed:", error instanceof Error ? error.message : error) }
}

const PLAN_MODE_BLOCKED_TOOLS = new Set(["Bash", "NotebookEdit"])
/**
 * The Blender MCP writes into the project (scenes, previews, exports, renders) and runs arbitrary Python, so in
 * plan mode only its read-only tools pass: scene_info, list_outputs and render_job (status, list, log).
 */
const BLENDER_TOOL_PREFIX = "mcp__blender__"
const PLAN_MODE_BLENDER_READ_TOOLS = new Set(["scene_info", "list_outputs"])
function blenderBlockedInPlanMode(toolName: string, toolInput: Record<string, unknown>): boolean {
  if (!toolName.startsWith(BLENDER_TOOL_PREFIX)) return false
  const tool = toolName.slice(BLENDER_TOOL_PREFIX.length)
  if (PLAN_MODE_BLENDER_READ_TOOLS.has(tool)) return false
  if (tool === "render_job") return toolInput.action === "cancel"
  return true
}
/** What a subagent is told when its question reaches nobody. */
// i18n-ignore: message for the model
const CHILD_NOBODY_TO_ASK =
  "Nobody can answer questions here. Choose the safest reversible default, continue with it, and say clearly what you assumed in your final answer."

/** The scope a subagent's questions are kept under (not the parent's sub-chat: a child outlives its parent's turn). */
export const childQuestionScope = (runId: string) => `child:${runId}`

/** The stored result of a question nobody answered in time (the renderer shows it as «время ответа истекло»). */
const ASK_USER_TIMED_OUT = "Timed out"

/**
 * The answer to ExitPlanMode in plan mode. The owner approves the plan from the plan card, so the call is
 * refused, but calmly: a shouted «DONT IMPLEMENT… FINISH CURRENT MESSAGE» made the model write a second,
 * defensive message after its summary («план готов, но я ничего не запускал») in every plan turn.
 */
export const EXIT_PLAN_MODE_DENIAL =
  "The plan is shown to the user in the plan card; they will approve it there. Do not start implementing. " +
  "End your turn now: do not repeat or restate the plan, and do not add a note that nothing was run."

/** Resolve every pending question (of one sub-chat, or all) as denied. */
export function clearPendingApprovals(message: string, subChatId?: string): void {
  for (const [toolUseId, pending] of [...pendingToolApprovals]) {
    if (subChatId && pending.subChatId !== subChatId) continue
    pendingToolApprovals.delete(toolUseId)
    pending.resolve({ approved: false, message })
    notifyClosed({ toolUseId, subChatId: pending.subChatId, outcome: "cancelled" })
  }
}

/** The renderer's answer to an AskUserQuestion; false when the question is no longer pending. */
export function respondToolApproval(input: { toolUseId: string } & ToolApprovalDecision): boolean {
  const pending = pendingToolApprovals.get(input.toolUseId)
  if (!pending) return false
  // The owner may type a key into an answer: it goes to the vault, the model gets the {{secret:NAME}} token.
  const safe = captureInDecision(pending.subChatId, input)
  pendingToolApprovals.delete(input.toolUseId)
  const decision = { approved: safe.approved, message: safe.message, updatedInput: safe.updatedInput }
  pending.resolve(decision)
  notifyClosed({ toolUseId: input.toolUseId, subChatId: pending.subChatId, outcome: safe.approved ? "answered" : "skipped", decision })
  return true
}

/**
 * Put a question to the owner: the `ask-user-question` part opens the dialog,
 * the answer comes back through `respondToolApproval`; no answer within the
 * wait is reported as timed out. Claude's AskUserQuestion and the questions of
 * ACP agents (engines/acp/agent-client.ts) both ask through here.
 */
export function askOwnerQuestion(context: {
  subChatId: string
  toolUseId: string
  questions: unknown
  emit: (chunk: UIMessageChunk) => unknown
  /** The wait for the answer; the stored setting (Settings, runs/ask-user-wait.ts) when omitted. */
  wait?: () => AskUserWait
  /** Where the question came from (the broker keeps it); Claude's AskUserQuestion when omitted. */
  source?: QuestionOrigin
  /** The run that asks (a child's own run id, for the broker to find its root task). */
  runId?: string | null
  /** The turn's abort signal: when it fires the question is dropped at once, not when the turn finishes tearing down. */
  signal?: AbortSignal
}): Promise<ToolApprovalDecision & { expired?: boolean }> {
  const { toolUseId } = context
  const wait = (context.wait ?? getAskUserWait)()
  // The broker stores (and routes) the question before the card exists and before anything blocks.
  let routed = false
  try {
    routed = questionHooks?.opened({ subChatId: context.subChatId, toolUseId, questions: context.questions, source: context.source ?? "ask_user", runId: context.runId ?? null }) === true
  } catch (error) {
    console.warn("[approvals] question hook failed:", error instanceof Error ? error.message : error)
  }
  // A subagent outside a project task has nobody to ask: it is told so at once, with no card nobody would see.
  if ((context.source === "child" || context.source === "api_agent") && !routed) return Promise.resolve({ approved: false, message: CHILD_NOBODY_TO_ASK })
  context.emit({ type: "ask-user-question", toolUseId, questions: context.questions } as UIMessageChunk)
  return new Promise<ToolApprovalDecision & { expired?: boolean }>((resolve) => {
    let timeoutId: NodeJS.Timeout | null = null
    const onAbort = () => {
      // A cancelled or redirected turn: an answer arriving now must not report itself delivered.
      if (!pendingToolApprovals.has(toolUseId)) return
      pendingToolApprovals.delete(toolUseId)
      finish({ approved: false, message: "Turn cancelled" })
      notifyClosed({ toolUseId, subChatId: context.subChatId, outcome: "cancelled" })
    }
    const finish = (decision: ToolApprovalDecision & { expired?: boolean }) => {
      if (timeoutId) clearTimeout(timeoutId)
      context.signal?.removeEventListener("abort", onAbort)
      resolve(decision)
    }
    if (wait.timeoutMs !== null) {
      timeoutId = setTimeout(() => {
        pendingToolApprovals.delete(toolUseId)
        // The UI keeps the question on screen as expired: answering it now sends an ordinary message.
        context.emit({ type: "ask-user-question-timeout", toolUseId } as UIMessageChunk)
        finish({ approved: false, message: ASK_USER_TIMED_OUT, expired: true })
        notifyClosed({ toolUseId, subChatId: context.subChatId, outcome: wait.onTimeout === "stop" ? "expired-stop" : "expired-continue" })
      }, wait.timeoutMs)
      timeoutId.unref?.()
    }
    pendingToolApprovals.set(toolUseId, { subChatId: context.subChatId, resolve: finish })
    if (context.signal?.aborted) onAbort()
    else context.signal?.addEventListener("abort", onAbort, { once: true })
  })
}

type PermissionResult =
  | { behavior: "allow"; updatedInput: unknown }
  /** `interrupt` ends the turn instead of letting the model go on after the refusal. */
  | { behavior: "deny"; message: string; interrupt?: boolean }

/**
 * The SDK's `canUseTool`: plan mode only edits .md files and never leaves the
 * plan; AskUserQuestion waits for the renderer's answer as long as the owner
 * chose in Settings (runs/ask-user-wait.ts) and mirrors the result into the
 * accumulated tool part and the stream. Out of time, the turn either ends with
 * the question still answerable (the answer then starts a new turn) or the
 * model is told to go on with the safest reversible default.
 */
export function createCanUseTool(context: {
  mode: "plan" | "agent"
  subChatId: string
  emit: (chunk: UIMessageChunk) => unknown
  /** The turn's accumulated parts (the AskUserQuestion part is updated in place). */
  parts: any[]
  /** The wait for an answer; the stored setting when omitted. */
  askUserWait?: () => AskUserWait
  /** The wait ran out in "stop" mode: the engine must end this turn. */
  stopTurn?: () => void
}) {
  return async (toolName: string, toolInput: Record<string, unknown>, options: { toolUseID: string; signal?: AbortSignal }): Promise<PermissionResult> => {
    if (context.mode === "plan") {
      if (toolName === "Edit" || toolName === "Write") {
        const filePath = typeof toolInput.file_path === "string" ? toolInput.file_path : ""
        if (!/\.md$/i.test(filePath)) return { behavior: "deny", message: 'Only ".md" files can be modified in plan mode.' }
      } else if (toolName === "ExitPlanMode") {
        return { behavior: "deny", message: EXIT_PLAN_MODE_DENIAL }
      } else if (PLAN_MODE_BLOCKED_TOOLS.has(toolName) || blenderBlockedInPlanMode(toolName, toolInput)) {
        return { behavior: "deny", message: `Tool "${toolName}" blocked in plan mode.` }
      }
    }
    if (toolName === "Bash") {
      // A project at its dev-server limit gets the reason instead of one more server (agent-processes/tools.ts).
      const refusal = devServerCapRefusal(context.subChatId, toolInput.command)
      if (refusal) return { behavior: "deny", message: refusal }
    }
    if (toolName !== "AskUserQuestion") return { behavior: "allow", updatedInput: toolInput }

    const { toolUseID } = options
    const wait = (context.askUserWait ?? getAskUserWait)()
    const response = await askOwnerQuestion({
      subChatId: context.subChatId, toolUseId: toolUseID, questions: (toolInput as any).questions, emit: context.emit, wait: () => wait, signal: options.signal,
    })
    const askToolPart = context.parts.find((part) => part.toolCallId === toolUseID && part.type === "tool-AskUserQuestion")
    if (!response.approved) {
      const errorMessage = response.message || "Skipped"
      if (askToolPart) {
        askToolPart.result = errorMessage
        askToolPart.state = "result"
      }
      context.emit({ type: "ask-user-question-result", toolUseId: toolUseID, result: errorMessage } as unknown as UIMessageChunk)
      if (!response.expired) return { behavior: "deny", message: errorMessage }
      if (wait.onTimeout === "continue") return { behavior: "deny", message: ASK_USER_CONTINUE_MESSAGE }
      context.stopTurn?.()
      return { behavior: "deny", message: ASK_USER_STOP_MESSAGE, interrupt: true }
    }
    const answerResult = { answers: (response.updatedInput as any)?.answers }
    if (askToolPart) {
      askToolPart.result = answerResult
      askToolPart.state = "result"
    }
    context.emit({ type: "ask-user-question-result", toolUseId: toolUseID, result: answerResult } as unknown as UIMessageChunk)
    return { behavior: "allow", updatedInput: response.updatedInput }
  }
}

/**
 * A subagent child's `canUseTool`: every tool is allowed, except that its AskUserQuestion goes to the project's main
 * agent through the broker (by the child's root task), not auto-allowed with no answers and not to the parent that
 * waits for it. A question nobody can answer, or that timed out, tells the child to continue with a safe default.
 */
export function createChildCanUseTool(context: {
  runId: string
  emit: (chunk: UIMessageChunk) => unknown
  signal?: AbortSignal
  askUserWait?: () => AskUserWait
}) {
  return async (toolName: string, toolInput: Record<string, unknown>, options?: { toolUseID?: string; signal?: AbortSignal }): Promise<PermissionResult> => {
    // The main agent wrote to this child (subagent_send): it reads it now, and repeats the call if it is still needed.
    const mail = takeChildMessages(context.runId)
    if (mail.length) return { behavior: "deny", message: `${describeChildMessages(mail)}\nThis tool call was held back so you read the message first; repeat it if it is still needed.` }
    if (toolName !== "AskUserQuestion") return { behavior: "allow", updatedInput: toolInput }
    const toolUseId = options?.toolUseID ?? crypto.randomUUID()
    const response = await askOwnerQuestion({
      subChatId: childQuestionScope(context.runId), toolUseId, questions: (toolInput as any).questions, emit: context.emit,
      wait: context.askUserWait, source: "child", runId: context.runId, signal: options?.signal ?? context.signal,
    })
    const report = (result: unknown) => context.emit({ type: "ask-user-question-result", toolUseId, result } as unknown as UIMessageChunk)
    if (!response.approved) {
      const message = response.expired ? ASK_USER_CONTINUE_MESSAGE : response.message || "Skipped"
      if (response.message !== CHILD_NOBODY_TO_ASK) report(response.message || "Skipped")
      return { behavior: "deny", message }
    }
    report({ answers: (response.updatedInput as any)?.answers })
    return { behavior: "allow", updatedInput: response.updatedInput }
  }
}
