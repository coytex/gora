import { inContext } from "../../../shared/chat-context"
/**
 * OpenAI-compatible endpoints (`openai:<id>`) as an engine adapter: the shared
 * pipeline (lib/runs/engine.ts) admits, persists and publishes the turn; this
 * module only streams it. The credential remains solely in the engine closure;
 * compatible endpoints are never registered as private ephemeral engines.
 */
import { z } from "zod"
import { normalizeAcpMcpAssistantMessage, normalizeAcpMcpStreamChunk } from "../../../shared/acp-mcp-tool-normalizer"
import { isOpenAICompatibleProviderId } from "../../../shared/openai-compatible"
import type { UIMessageChunk } from "../claude/types"
import { isDatabaseOpen } from "../db"
import { isDemoMode, runDemoEngineTurn } from "../demo"
import { isLockedTurn } from "../life/locked-turn"
import { createLifeAcpTools } from "../life/mcp-server"
import { turnMessageWrap } from "../life/turn-context"
import { createProjectAcpTools } from "../project-orchestrator/tools"
import {
  abortEngineRuns,
  engineTurnInputSchema,
  imageAttachmentSchema,
  startEngineRun,
  type EngineAdapter,
  type EngineTurn,
} from "../runs/engine"
import { redactPrivateDisclosureMessages } from "../runs/private-tool-results"
import { getRunRegistry, type RunOutcome, type StartRunResult } from "../runs/registry"
import { settleCancelledUiStream } from "../runs/ui-stream"
import { resolveProjectPathFromWorktree } from "../claude-config"
import { createSkillTool, listSkillsForAgents, skillsGuide } from "../agent-skills/api-skills"
import { activeGoraMcpServers } from "../gora-plugins/active"
import { hubAiSdkTools } from "../gora-plugins/hub/expose"
import { createMcpToolset, mcpGuide, type McpToolset } from "../gora-plugins/mcp-client"
import { createHookSession, wrapToolsWithHooks } from "../gora-plugins/hooks/session"
import { emptyEffect } from "../gora-plugins/hooks/types"
import { loadEnabledHooks } from "../gora-plugins/hooks/load"
import { quietNoticeChunks, withPromptContext } from "../gora-plugins/hooks/turn"
import { tm } from "../i18n"
import { createManagedAcpTools, MANAGED_SUBAGENT_GUIDE } from "../subagents/managed-tools"
import { routingGuideForChat } from "../subagents/policy-guide"
import { isPrivateSession } from "../engines/acp/codex-docker-mode"
import { previewGuideForChat } from "../preview-tools/guide"
import { getOpenAICompatibleProvider } from "./config"
import { compatibleError, compatibleHistory, compatibleLanguageModel, compatibleReasoningOptions, historyTokenBudget, promptReserveTokens, windowCompatibleHistory, withTurnContext } from "./runtime"
import { isLocalBaseUrl, probeOpenAICompatibleContextSize } from "./context-size"
import { runOpenAICompatibleChild } from "./child"
import { streamCompatibleTurn } from "./stream"
import { createWorkspaceTools, workspaceAccess, workspaceGuide } from "./workspace-tools"

export const openaiCompatibleChatInputSchema = engineTurnInputSchema.extend({
  chatId: z.string().min(1),
  subChatId: z.string().min(1),
  runId: z.string().min(1),
  userMessageId: z.string().min(1),
  providerId: z.string().refine(isOpenAICompatibleProviderId),
  model: z.string().trim().min(1).max(500),
  prompt: z.string().max(2_000_000),
  images: z.array(imageAttachmentSchema.extend({
    base64Data: z.string().max(28_000_000),
    mediaType: z.string().regex(/^image\//),
  })).max(20).optional(),
})
export type OpenAICompatibleTurnInput = z.infer<typeof openaiCompatibleChatInputSchema>

type CompatibleProvider = Awaited<ReturnType<typeof getOpenAICompatibleProvider>>

// i18n-ignore: instructions for the model
const DEFAULT_SYSTEM_PROMPT =
  "You are the Gora project assistant working in the project folder. Use your tools to inspect and change the project and to coordinate work. Never claim to execute tools that are unavailable."

export const openaiCompatibleAdapter: EngineAdapter<OpenAICompatibleTurnInput, CompatibleProvider> = {
  id: "openai-compatible",
  inputSchema: openaiCompatibleChatInputSchema,
  providerOf: (input) => input.providerId,
  ownsProvider: isOpenAICompatibleProviderId,
  // The renderer's cwd is untrusted here: the turn runs in the chat's own folder.
  cwdSource: "chat",
  supportsLockedTurns: true,
  workspaceEngine: null,
  prepare: (input) => getOpenAICompatibleProvider(input.providerId),
  describeError: (error) => compatibleError(error),
  run: runOpenAICompatibleTurn,
  runChild: runOpenAICompatibleChild,
}

/** One ordinary chat run on a compatible endpoint. */
export function startOpenAICompatibleRun(
  input: OpenAICompatibleTurnInput,
  options: { clientMessageId?: string; signal?: AbortSignal } = {},
): Promise<StartRunResult> {
  return startEngineRun(openaiCompatibleAdapter, input, {
    clientMessageId: options.clientMessageId ?? input.userMessageId,
    signal: options.signal,
  })
}

/** A stream the provider failed carries its message into the run row (`error_text`), not only into the event log. */
export function failureOutcome(failed: boolean, aborted: boolean, streamErrorText: string | undefined): { errorText?: string } {
  return failed && !aborted ? { errorText: streamErrorText || "Provider request failed" } : {}
}

async function runOpenAICompatibleTurn(turn: EngineTurn<OpenAICompatibleTurnInput, CompatibleProvider>): Promise<RunOutcome> {
  if (isDemoMode()) return runDemoEngineTurn(turn)
  const { input, prepared: provider, run, scope, documentPrompt, hub } = turn
  // Fresh per turn, on the latest user message only (history keeps none).
  const turnWrap = documentPrompt ? null : turnMessageWrap({ deviceContext: input.deviceContext, subChatId: input.subChatId, hub: Boolean(hub) })
  const abort = run.abortController
  let reader: ReadableStreamDefaultReader<any> | undefined
  let failed = false
  // The provider message of the stream error, kept so the run row carries it (error_text) and not only the event log.
  let streamErrorText: string | undefined
  let pendingFinish: UIMessageChunk | null = null
  let mcp: McpToolset | undefined
  const send = (chunk: any) => run.sink.emit(normalizeAcpMcpStreamChunk(chunk) as UIMessageChunk)
  try {
    turn.requireActive()
    const originalMessages = turn.transcript().messages
    // Hub, document and locked-phone turns have no project folder; plan mode only looks; a private project gets no shell.
    const access = workspaceAccess({
      cwd: scope.cwd, mode: input.mode, noProject: Boolean(documentPrompt || hub || scope.document || scope.hub || isLockedTurn(input.deviceContext)),
      privateProject: isPrivateSession(scope.cwd, input.chatId),
    })
    // The owner's plugin hooks, run by Gora in front of this engine. A turn that may not run code (plan mode,
    // a private project, hub, document, locked phone: access is not "full") runs none.
    const hooks = createHookSession({
      engine: "openai-compatible", sessionId: input.subChatId, cwd: scope.cwd, projectDir: resolveProjectPathFromWorktree(scope.cwd) || scope.cwd,
      enabled: access === "full", load: loadEnabledHooks, signal: abort.signal,
      report: (notice) => { for (const chunk of quietNoticeChunks(tm("srvMisc.hooks.notice", { text: notice }))) send(chunk) },
    })
    const tools: Record<string, any> = {
      ...createWorkspaceTools({ cwd: scope.cwd, access }),
      ...(scope.document || scope.hub
        ? createLifeAcpTools({
            sourceChatId: input.chatId, deviceContext: input.deviceContext, runId: run.runId,
            requestId: input.documentContext?.requestId ?? `${input.subChatId}:${run.runId}`,
            documentContext: input.documentContext, engine: "acp",
          })
        : createProjectAcpTools({ chatId: input.chatId, subChatId: input.subChatId, compactTools: true })),
      // Locked phone: the lock-screen allowlist only, no subagents.
      ...(isLockedTurn(input.deviceContext) ? {} : createManagedAcpTools({
        parent: { runId: run.runId, chatId: run.chatId, subChatId: run.subChatId },
        provider: input.providerId, model: input.model, cwd: scope.cwd, mode: input.mode, signal: run.signal,
        noPreview: Boolean(scope.document || scope.hub),
      })),
    }
    // What the owner's plugins and skills bring, the same as for the other engines: the skills index with a
    // Skill tool, and the MCP servers of Gora's registry as tools. Hub, document and locked-phone turns have
    // neither; a read-only (plan) or private turn gets skills but no MCP (a server reaches the host).
    const pluginParts: { skills: Awaited<ReturnType<typeof listSkillsForAgents>>; serverNames: string[] } = { skills: [], serverNames: [] }
    if (access !== "none") {
      pluginParts.skills = await listSkillsForAgents({ cwd: scope.cwd })
      Object.assign(tools, createSkillTool(pluginParts.skills))
      if (access === "full") {
        mcp = await createMcpToolset(await activeGoraMcpServers({ projectPath: resolveProjectPathFromWorktree(scope.cwd) || scope.cwd }), { signal: abort.signal })
        Object.assign(tools, mcp.tools)
        // The plugins' remote servers through the hub (never in a hub or document turn, never on a locked phone).
        if (!(scope.document || scope.hub) && !isLockedTurn(input.deviceContext)) Object.assign(tools, await hubAiSdkTools({ projectPath: resolveProjectPathFromWorktree(scope.cwd) || scope.cwd, signal: abort.signal }))
        pluginParts.serverNames = [...new Set(Object.keys(mcp.tools).map((name) => name.split("__")[1]!))]
      }
    }
    // PreToolUse and PostToolUse: Gora executes every tool of this engine, so a hook can refuse one or change its input.
    wrapToolsWithHooks(tools, hooks)
    for (const tool of Object.values(tools)) {
      const execute = tool.execute
      if (execute) tool.execute = async (args: any, toolOptions: any) => {
        turn.requireActive()
        const result = await execute(args, { ...toolOptions, abortSignal: abort.signal })
        turn.requireActive()
        return result
      }
    }
    // The Preview panel section: project chats only (no hub, no document turn, not on a locked phone), and only when its tools can work.
    const previewGuide = documentPrompt || hub || isLockedTurn(input.deviceContext) ? "" : previewGuideForChat(input.chatId, input.providerId)
    const previewSection = previewGuide ? `\n\n${previewGuide}` : ""
    const startedAt = Date.now()
    // SessionStart (the first turn of the chat) and UserPromptSubmit run before the prompt is sent: a block ends the turn with the
    // reason shown to the owner, added context goes to the model with the prompt.
    const firstTurn = inContext(originalMessages).filter((message: any) => message?.role === "user").length <= 1
    const [started, submitted] = await Promise.all([firstTurn ? hooks.sessionStart("startup") : Promise.resolve(emptyEffect()), hooks.userPromptSubmit(input.prompt)])
    const refusal = submitted.block ?? submitted.stopReason
    if (refusal) {
      const errorText = tm("srvMisc.hooks.blocked", { reason: refusal })
      send({ type: "error", errorText })
      return { status: "failed", errorText, providerSessionId: null }
    }
    const guide = workspaceGuide(access, scope.cwd)
    const pluginGuide = [skillsGuide(pluginParts.skills), mcpGuide(pluginParts.serverNames)].filter(Boolean).join("\n\n")
    const basePrompt = documentPrompt ?? hub?.systemPrompt ?? `${DEFAULT_SYSTEM_PROMPT}${guide ? `\n\n${guide}` : ""}${pluginGuide ? `\n\n${pluginGuide}` : ""}`
    const system = `${basePrompt}${started.additionalContext.length ? `\n\n${started.additionalContext.join("\n\n")}` : ""}\n\n${MANAGED_SUBAGENT_GUIDE}${routingGuideForChat(input.chatId)}${previewSection}`
    // What the model can take: the server's context size less the system prompt and tools; older messages and big tool outputs go first.
    const contextSize = await probeOpenAICompatibleContextSize(provider).catch(() => null)
    const historyBudget = historyTokenBudget(contextSize, promptReserveTokens(system, tools), { local: contextSize !== null || isLocalBaseUrl(provider.baseUrl) })
    const replay = (messages: any[]) => windowCompatibleHistory(compatibleHistory(messages, { toolChars: Math.min(16_000, historyBudget), oldToolChars: 2_000 }), historyBudget).messages
    const history = withPromptContext(replay(originalMessages), submitted.additionalContext.join("\n\n"))
    let lastResponse: any = null
    const open = (messages: any[], originals: any[]) => streamCompatibleTurn({
      model: compatibleLanguageModel(provider, input.model),
      system,
      messages,
      tools,
      // Вкл/Выкл in the composer → the template's enable_thinking (only offered where the template has it).
      providerOptions: compatibleReasoningOptions(provider.id, input.reasoning).providerOptions,
      abortSignal: abort.signal,
      originalMessages: originals,
      modelId: input.model,
      providerId: input.providerId,
      startedAt,
      isFailed: () => failed,
      onStreamError: () => { failed = true },
      errorText: (error) => { streamErrorText = compatibleError(error, provider.apiKey); return streamErrorText },
      onFinish: async ({ responseMessage }) => {
        if (!run.isAuthoritative() || getRunRegistry().isFenced() || !isDatabaseOpen()) return
        turn.requireScope()
        const response = redactPrivateDisclosureMessages(normalizeAcpMcpAssistantMessage(responseMessage, { normalizeState: true })) as typeof responseMessage
        if (!response.parts?.some((part: any) => (part.type === "text" && part.text) || part.type?.startsWith("tool-"))) return
        lastResponse = response
        // A provider switch must not replay a foreign session id: clear it.
        await turn.saveAssistantMessage(response as any, {
          sessionId: null, successful: !failed && !abort.signal.aborted, aborted: abort.signal.aborted,
        })
      },
    })
    const pump = async () => {
      while (true) {
        const { done, value } = await reader!.read()
        if (done) break
        if (abort.signal.aborted) { await settleCancelledUiStream(reader!); break }
        turn.requireActive()
        if (value.type === "finish") pendingFinish = value as UIMessageChunk
        else send(value)
      }
    }
    reader = open(turnWrap ? withTurnContext(history, turnWrap.before, turnWrap.after) : history, originalMessages)
    await pump()
    // Stop: Gora knows the turn is about to end. A hook that asks the agent to go on gets its reason sent as the next
    // message (a second pass in this run); the hook session caps how many times (the loop guard).
    while (!failed && !abort.signal.aborted && lastResponse) {
      const stop = await hooks.stop()
      if (!stop.block) break
      const reasonMessage = { id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text: stop.block }] }
      const originals = [...originalMessages, lastResponse, reasonMessage]
      lastResponse = null
      reader.releaseLock()
      reader = open(replay(originals), originals)
      await pump()
    }
    return { status: abort.signal.aborted ? "cancelled" : failed ? "failed" : "completed", ...failureOutcome(failed, abort.signal.aborted, streamErrorText), providerSessionId: null, finishChunk: pendingFinish }
  } catch (error) {
    failed = true
    const cancelled = abort.signal.aborted
    // Scope/tool failures must stop the owned network and children too,
    // while preserving failed (rather than user-cancelled) outcome semantics.
    if (!cancelled) abort.abort()
    if (reader) await settleCancelledUiStream(reader)
    const errorText = compatibleError(error, provider.apiKey)
    if (!cancelled) send({ type: "error", errorText })
    return { status: cancelled ? "cancelled" : "failed", errorText, providerSessionId: null }
  } finally {
    try { reader?.releaseLock() } catch { /* Timed-out cancellation may still own a pending read. */ }
    await mcp?.close()
  }
}

/** Shutdown: seal admission, then cancel every compatible run (their drains still persist partial output). */
export function abortAllOpenAICompatibleRuns(): Promise<void> {
  return abortEngineRuns(isOpenAICompatibleProviderId, { seal: true })
}
