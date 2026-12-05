/**
 * An OpenAI-compatible endpoint (`openai:<connectionId>`) as a Task child: Gora's own agent loop on
 * the endpoint's model, in the task's folder, with the same workspace tools as an API-agent chat
 * (Bash, Read, Write, Edit, Glob) under the same limits (plan mode reads only, a private project has
 * no shell). Its steps stream into the child's events like any other engine's; the final text is
 * what the parent's Task call returns. A child cannot start Task children of its own.
 */
import { tool as aiTool } from "ai"
import { z } from "zod"
import { askOwnerQuestion, childQuestionScope } from "../engines/claude/approvals"
import { describeChildMessages, takeChildMessages } from "../subagents/child-mailbox"
import { normalizeAcpMcpStreamChunk } from "../../../shared/acp-mcp-tool-normalizer"
import { parseLimitError, withLimitTag } from "../../../shared/usage-limits-parse"
import type { UIMessageChunk } from "../claude/types"
import { isPrivateSession } from "../engines/acp/codex-docker-mode"
import type { ChildTurn } from "../runs/engine"
import { settleCancelledUiStream } from "../runs/ui-stream"
import { resolveProjectPathFromWorktree } from "../claude-config"
import { loadEnabledHooks } from "../gora-plugins/hooks/load"
import { createHookSession, wrapToolsWithHooks } from "../gora-plugins/hooks/session"
import { quietNoticeChunks } from "../gora-plugins/hooks/turn"
import { tm } from "../i18n"
import { getOpenAICompatibleProvider } from "./config"
import { compatibleError, compatibleLanguageModel, compatibleReasoningOptions } from "./runtime"
import { streamCompatibleTurn } from "./stream"
import { createWorkspaceTools, workspaceAccess, workspaceGuide } from "./workspace-tools"
import { serviceJobAcpTools, serviceJobGuide } from "../service-jobs/tools"

/** Tool steps a child may take: a coding task needs more than a chat answer. */
export const CHILD_MAX_STEPS = 60

// i18n-ignore: instructions for the model
function childSystemPrompt(agentName: string | undefined, guide: string, canAsk: boolean): string {
  return [
    `You are the "${agentName ?? "worker"}" subagent of a Gora agent. Do the task you are given in your working folder with your tools, then stop.`,
    canAsk
      ? "When something blocks you and a wrong guess is costly, call ask_main with ONE concrete question (and the options, if there are any): it goes to the project's main agent, who answers or asks the owner. Otherwise make the most reasonable choice and say so in your report."
      : "You cannot ask the owner questions: when something is unclear, make the most reasonable choice and say so in your report.",
    "Finish with a short report as plain text: what you did, the files you changed, and what is still open or failed. That text is returned to the agent that gave you the task.",
    guide,
  ].filter(Boolean).join("\n\n")
}

/** `ask_main`: the child's question, answered by the project's main agent (or the owner); no time cap on the tool. */
function askMainTool(turn: ChildTurn) {
  return aiTool({
    description: "Ask the project's main agent ONE concrete question that blocks you; it answers, or asks the owner. Returns the answer.",
    inputSchema: z.object({
      question: z.string().min(1).describe("One concrete question."),
      options: z.array(z.string()).max(8).optional().describe("The answers you can act on, if there are a few."),
    }),
    execute: async ({ question, options }, callOptions) => {
      const toolUseId = (callOptions as { toolCallId?: string } | undefined)?.toolCallId ?? crypto.randomUUID()
      const response = await askOwnerQuestion({
        subChatId: childQuestionScope(turn.input.runId), toolUseId,
        questions: [{ question, header: "Question", options: (options ?? []).map((label) => ({ label, description: "" })), multiSelect: false }],
        emit: (chunk) => turn.emit(chunk), source: "api_agent", runId: turn.input.runId, signal: turn.signal,
      })
      if (!response.approved) {
        return { answered: false, note: response.expired ? "No answer yet. Choose the safest reversible default, continue with it and say what you assumed." : response.message ?? "No answer." }
      }
      return { answered: true, answers: (response.updatedInput as { answers?: unknown } | undefined)?.answers ?? null }
    },
  })
}

/** What the provider said, as plain text a limit parser can read: status, body and `Retry-After` of an HTTP error. */
export function rawProviderErrorText(error: unknown): string {
  const e = error as { message?: unknown; statusCode?: unknown; responseBody?: unknown; responseHeaders?: Record<string, string> } | undefined
  const retryAfter = e?.responseHeaders?.["retry-after"] ?? e?.responseHeaders?.["Retry-After"]
  return [
    typeof e?.statusCode === "number" ? `HTTP ${e.statusCode}` : "",
    typeof e?.message === "string" ? e.message : "",
    typeof e?.responseBody === "string" ? e.responseBody.slice(0, 600) : "",
    retryAfter ? `Retry-After: ${retryAfter}` : "",
  ].filter(Boolean).join(" ")
}

/** The failure the run reports: the readable provider message, tagged with its usage limit when it is one. */
export function childErrorMessage(error: unknown, apiKey?: string, now = Date.now()): string {
  return withLimitTag(compatibleError(error, apiKey), parseLimitError(rawProviderErrorText(error), { now }))
}

export async function runOpenAICompatibleChild(turn: ChildTurn): Promise<void> {
  const { input } = turn
  const provider = await getOpenAICompatibleProvider(input.provider)
  const model = input.model || provider.defaultModel || provider.models[0]
  if (!model) throw new Error("The connection has no model selected.") // i18n-ignore: failure reason read by the parent agent
  const access = workspaceAccess({
    cwd: input.cwd, mode: input.mode, noProject: false,
    privateProject: isPrivateSession(input.cwd, input.managedParent?.chatId),
  })
  if (access === "none") throw new Error(`The working folder ${input.cwd} does not exist on the machine that runs Gora's backend.`) // i18n-ignore: failure reason read by the parent agent
  // The helper of a service job also gets the project tools its feature registered (and their guide: a chat turn gets it from the engine).
  const tools: Record<string, any> = { ...createWorkspaceTools({ cwd: input.cwd, access }), ...serviceJobAcpTools(input.managedParent) }
  // The child's own plugin hooks: PreToolUse and PostToolUse on all its tools, SubagentStop when it ends (never Stop: it is not the main agent).
  const hooks = createHookSession({
    engine: "openai-compatible", sessionId: input.runId, cwd: input.cwd, projectDir: resolveProjectPathFromWorktree(input.cwd) || input.cwd,
    enabled: access === "full", load: loadEnabledHooks, signal: turn.signal,
    report: (notice) => { for (const chunk of quietNoticeChunks(tm("srvMisc.hooks.notice", { text: notice }))) turn.emit(chunk as UIMessageChunk) },
  })
  // A child of a project task can ask the project's main agent (the QuestionBroker routes it by the root task).
  if (input.managedParent && !input.managedParent.serviceJob) tools.ask_main = askMainTool(turn)
  wrapToolsWithHooks(tools, hooks)
  for (const tool of Object.values(tools)) {
    const execute = tool.execute
    if (!execute) continue
    // A message the main agent sent (subagent_send) is read with the result of the next tool call.
    tool.execute = async (args: any, options: any) => {
      const result = await execute(args, { ...options, abortSignal: turn.signal })
      const mail = takeChildMessages(input.runId)
      if (!mail.length) return result
      const note = describeChildMessages(mail)
      return typeof result === "string" ? `${result}\n\n${note}` : { result, messageFromMainAgent: note }
    }
  }
  let failed = false
  let lastError: unknown
  let streamError: string | undefined
  let lastText = ""
  const system = childSystemPrompt(input.agentName, [workspaceGuide(access, input.cwd), await serviceJobGuide(input.managedParent, input.cwd)].filter(Boolean).join("\n\n"), Boolean(tools.ask_main))
  const open = (messages: any[]) => streamCompatibleTurn({
    model: compatibleLanguageModel(provider, model),
    system,
    messages,
    tools,
    providerOptions: compatibleReasoningOptions(provider.id, null).providerOptions,
    abortSignal: turn.signal,
    originalMessages: [],
    modelId: model,
    providerId: input.provider,
    startedAt: Date.now(),
    isFailed: () => failed,
    onStreamError: () => { failed = true },
    errorText: error => { lastError = error; streamError = childErrorMessage(error, provider.apiKey); return streamError },
    onFinish: async ({ responseMessage }) => {
      lastText = (Array.isArray(responseMessage?.parts) ? responseMessage.parts : []).filter((part: any) => part?.type === "text").map((part: any) => part.text).join("")
    },
    maxSteps: CHILD_MAX_STEPS,
  })
  const pump = async (reader: ReturnType<typeof open>) => {
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (turn.signal.aborted) { await settleCancelledUiStream(reader); break }
        turn.emit(normalizeAcpMcpStreamChunk(value) as UIMessageChunk)
      }
    } finally {
      try { reader.releaseLock() } catch { /* a cancelled read may still hold the lock */ }
    }
  }
  const messages: any[] = [{ role: "user", content: input.prompt }]
  await pump(open(messages))
  // SubagentStop: the child is about to end. A hook that wants its work to go on has its reason sent as the next message
  // (a second pass; the hook session caps how many times). It runs for a child the parent does not wait for too.
  while (!failed && !turn.signal.aborted) {
    const stop = await hooks.stop({ subagent: true })
    if (!stop.block) break
    messages.push({ role: "assistant", content: lastText || "(no text)" }, { role: "user", content: stop.block })
    lastText = ""
    await pump(open(messages))
  }
  if (failed && !turn.signal.aborted) {
    throw new Error(lastError ? childErrorMessage(lastError, provider.apiKey) : streamError ?? "The model request failed.") // i18n-ignore: failure reason read by the parent agent
  }
}
