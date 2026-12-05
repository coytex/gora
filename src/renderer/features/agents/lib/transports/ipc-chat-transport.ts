import { translate } from "../../../../lib/i18n"
import { toast } from "sonner"
import { claudeResumeSessionId } from "../../../../../shared/claude-session"
import {
  claudeLoginModalConfigAtom,
  agentsLoginModalOpenAtom,
  enableTasksAtom,
  historyEnabledAtom,
  sessionInfoAtom,
} from "../../../../lib/atoms"
import { appStore } from "../../../../lib/jotai-store"
import { withSubChatSessionInfo } from "../../../../lib/session-info"
import { trpcClient } from "../../../../lib/trpc"
import { getProviderStatusCached } from "../provider-status-cache"
import type { RunViewerControls } from "../run-replay"
import { resolveClaudeModelId } from "../claude-model-catalog"
import { turnReasoning } from "../chat-reasoning"
import {
  compactingSubChatsAtom,
  pendingAuthRetryMessageAtom,
  pendingUserQuestionsAtom,
  subChatModelIdAtomFamily,
} from "../../atoms"
import { assertLegacySubagentProfile, captureLegacyForTurn, legacySelectionForTurn } from "./legacy-turn"
import { isQuestionChunk, trackQuestionChunk } from "./question-chunks"
import {
  RunChatTransport,
  type PreparedTurn,
  type RunChatTransportConfig,
  type TurnContext,
  type UIMessageChunk,
} from "./run-chat-transport"

// Error categories and their user-friendly messages
const errorToastConfig = (): Record<
  string,
  {
    title: string
    description: string
    action?: { label: string; onClick: () => void }
  }
> => ({
  AUTH_FAILED_SDK: {
    title: translate("chat.ipcError.authFailed.title"),
    description: translate("chat.ipcError.authFailed.description"),
    action: {
      label: translate("chat.ipcError.copyCommand"),
      onClick: () => navigator.clipboard.writeText("claude login"),
    },
  },
  INVALID_API_KEY_SDK: {
    title: translate("chat.ipcError.invalidKey.title"),
    description:
      translate("chat.ipcError.invalidKey.description"),
  },
  INVALID_API_KEY: {
    title: translate("chat.ipcError.invalidKey.title"),
    description:
      translate("chat.ipcError.invalidKey.description"),
  },
  RATE_LIMIT_SDK: {
    title: translate("chat.ipcError.rateLimit.title"),
    description: translate("chat.ipcError.rateLimit.description"),
    action: {
      label: translate("chat.ipcError.rateLimit.action"),
      onClick: () => openUsagePage(),
    },
  },
  RATE_LIMIT: {
    title: translate("chat.ipcError.rateLimit.title"),
    description: translate("chat.ipcError.rateLimit.description"),
    action: {
      label: translate("chat.ipcError.rateLimit.action"),
      onClick: () => openUsagePage(),
    },
  },
  OVERLOADED_SDK: {
    title: translate("chat.ipcError.overloaded.title"),
    description:
      translate("chat.ipcError.overloaded.description"),
  },
  PROCESS_CRASH: {
    title: translate("chat.ipcError.crash.title"),
    description:
      translate("chat.ipcError.crash.description"),
  },
  SESSION_EXPIRED: {
    title: translate("chat.ipcError.sessionExpired.title"),
    description:
      translate("chat.ipcError.sessionExpired.description"),
  },
  EXECUTABLE_NOT_FOUND: {
    title: translate("chat.ipcError.cliMissing.title"),
    description:
      translate("chat.ipcError.cliMissing.description"),
    action: {
      label: translate("chat.ipcError.copyCommand"),
      onClick: () =>
        navigator.clipboard.writeText(
          "npm install -g @anthropic-ai/claude-code",
        ),
    },
  },
  NETWORK_ERROR: {
    title: translate("chat.ipcError.network.title"),
    description: translate("chat.ipcError.network.description"),
  },
  AUTH_FAILURE: {
    title: translate("chat.ipcError.authFailure.title"),
    description: translate("chat.ipcError.authFailure.description"),
  },
  USAGE_POLICY_VIOLATION: {
    title: translate("chat.ipcError.apiOutage.title"),
    description: translate("chat.ipcError.apiOutage.description"),
  },
  // SDK_ERROR and other unknown errors use chunk.errorText for description
})

function openUsagePage(): void {
  void trpcClient.external.openExternal.mutate("https://claude.ai/settings/usage")
}

export type IPCChatTransportConfig = RunChatTransportConfig & {
  model?: string
}

const forceFreshSessionSubChats = new Set<string>()

/** Force the next Claude/OpenRouter turn to start without prior SDK context. */
export function forceFreshClaudeSession(subChatId: string): void {
  forceFreshSessionSubChats.add(subChatId)
}

/** Claude Code turns, run by the main process through the Agent SDK. */
export class IPCChatTransport extends RunChatTransport<IPCChatTransportConfig> {
  readonly provider = "claude-code" as const
  protected readonly tag = "claude"

  protected onTurnStart(turn: TurnContext): void {
    captureLegacyForTurn(turn)
  }

  protected async prepareTurn(turn: TurnContext): Promise<PreparedTurn> {
    const { subChatId, chatId, cwd, projectPath } = this.config

    // Only Claude can resume its latest session. Other providers' IDs may be
    // UUIDs too, so ownership must be checked as well as the ID format.
    const forceNewSession = forceFreshSessionSubChats.delete(subChatId)
    turn.forceNewSession = forceNewSession
    const sessionId = forceNewSession ? undefined : claudeResumeSessionId(turn.messages)

    // The chat's level → the CLI's --effort (main maps it on the turn's model); «Ультракод» too.
    // Models without adaptive thinking (Haiku 4.5, Opus 4.5) offer Вкл/Выкл: main turns «Выкл»
    // into thinking off and «Вкл» (their default) into the 32K budget.
    const reasoning = turnReasoning(subChatId, "claude-code")
    const historyEnabled = appStore.get(historyEnabledAtom)
    const enableTasks = appStore.get(enableTasksAtom)

    // Read model selection dynamically per sub-chat (so split panes stay independent)
    const selectedModelId = appStore.get(subChatModelIdAtomFamily(subChatId))
    const modelString = resolveClaudeModelId(selectedModelId)

    const availability = await getProviderStatusCached()
    if (!availability.providers["claude-code"].available) {
      throw new Error(
        availability.providers["claude-code"].detail ||
          "Claude Code is unavailable. Configure it in Settings → Providers.",
      )
    }

    const legacySubagentSelection = await legacySelectionForTurn(turn, availability)
    turn.abortSignal?.throwIfAborted()
    assertLegacySubagentProfile(legacySubagentSelection)

    return {
      input: {
        legacySubagentSelection,
        subChatId,
        chatId,
        prompt: turn.prompt,
        documentContext: this.config.documentContext?.(),
        cwd,
        projectPath, // Original project path for MCP config lookup
        mode: turn.mode,
        sessionId,
        forceNewSession,
        ...(reasoning ? { reasoning } : {}),
        ...(modelString && { model: modelString }),
        historyEnabled,
        enableTasks,
        ...(turn.images.length > 0 && { images: turn.images }),
      },
    }
  }

  /**
   * Per-chunk side effects of a Claude stream (questions, compaction, session
   * info, auth, toasts). Returns the chunk to enqueue or null to drop it.
   */
  protected transformChunk(chunk: UIMessageChunk, viewer: RunViewerControls, turn: TurnContext): UIMessageChunk | null {
    const { subChatId, chatId } = this.config

    // Questions to the owner: dialog, timeout, result (shared with the ACP engines).
    if (isQuestionChunk(chunk)) trackQuestionChunk(chunk, { subChatId, chatId })

    // Handle compacting status - track in atom for UI display
    if (
      (chunk.type === "tool-input-start" && chunk.toolName === "Compact") ||
      (chunk.type === "tool-input-available" && chunk.toolName === "Compact")
    ) {
      const newCompacting = new Set(appStore.get(compactingSubChatsAtom))
      newCompacting.add(subChatId)
      appStore.set(compactingSubChatsAtom, newCompacting)
    }
    if (
      (chunk.type === "tool-output-available" && chunk.toolCallId?.startsWith("compact-")) ||
      (chunk.type === "tool-output-error" && chunk.toolCallId?.startsWith("compact-"))
    ) {
      const newCompacting = new Set(appStore.get(compactingSubChatsAtom))
      newCompacting.delete(subChatId)
      appStore.set(compactingSubChatsAtom, newCompacting)
    }

    // Handle session init - store MCP servers, plugins, tools info
    if (chunk.type === "session-init") {
      console.log("[MCP] Received session-init:", {
        tools: chunk.tools?.length,
        mcpServers: chunk.mcpServers,
        plugins: chunk.plugins,
        skills: chunk.skills?.length,
        allTools: chunk.tools,
      })
      appStore.set(sessionInfoAtom, (previous) => withSubChatSessionInfo(previous, subChatId, {
        tools: chunk.tools,
        mcpServers: chunk.mcpServers,
        plugins: chunk.plugins,
        skills: chunk.skills,
      }))
    }

    // Clear pending questions ONLY when agent has moved on
    // Don't clear on tool-input-* chunks (still building the question input)
    // Clear when we get tool-output-* (answer received) or text-delta (agent moved on)
    const shouldClearOnChunk =
      chunk.type !== "ask-user-question" &&
      chunk.type !== "ask-user-question-timeout" &&
      chunk.type !== "ask-user-question-result" &&
      !chunk.type.startsWith("tool-input") &&
      chunk.type !== "start" &&
      chunk.type !== "start-step"

    if (shouldClearOnChunk) {
      const currentMap = appStore.get(pendingUserQuestionsAtom)
      if (currentMap.has(subChatId)) {
        const newMap = new Map(currentMap)
        newMap.delete(subChatId)
        appStore.set(pendingUserQuestionsAtom, newMap)
      }
      // NOTE: Do NOT clear expired questions here. After a timeout,
      // the agent continues and emits new chunks — that's expected.
      // Expired questions should persist until the user answers,
      // dismisses, or sends a new message.
    }

    // Handle authentication errors - show Claude login modal
    if (chunk.type === "auth-error") {
      // Store the failed message for retry after successful auth
      // readyToRetry=false prevents immediate retry - modal sets it to true on OAuth success
      // (a replayed run has no prompt here: the login modal alone, no auto-retry)
      if (turn.prompt) {
        appStore.set(pendingAuthRetryMessageAtom, {
          subChatId,
          provider: "claude-code",
          prompt: turn.prompt,
          ...(turn.images.length > 0 && { images: turn.images }),
          readyToRetry: false,
        })
      }
      appStore.set(claudeLoginModalConfigAtom, {
        hideCustomModelSettingsLink: false,
        autoStartAuth: false,
      })
      appStore.set(agentsLoginModalOpenAtom, true)
      // Fail (not close) the stream so the SDK Chat resets status from
      // "streaming" to "ready" and the user can retry after logging in.
      this.log("auth error")
      viewer.fail(new Error("Authentication required"))
      return null
    }

    // Handle retry notification - show friendly toast instead of scary error
    if (chunk.type === "retry-notification") {
      toast.info(translate("chat.ipcError.retryTitle"), {
        description: chunk.message || translate("chat.ipcError.retryDescription"),
        duration: 4000,
      })
      return null
    }

    // Handle errors - show toast to user FIRST before anything else
    if (chunk.type === "error") {
      const category = chunk.debugInfo?.category || "UNKNOWN"

      console.error(`[SDK ERROR] ========================================`)
      console.error(`[SDK ERROR] Category: ${category}`)
      console.error(`[SDK ERROR] Error text: ${chunk.errorText}`)
      console.error(`[SDK ERROR] Chat ID: ${chatId}`)
      console.error(`[SDK ERROR] SubChat ID: ${subChatId}`)
      console.error(`[SDK ERROR] CWD: ${this.config.cwd}`)
      console.error(`[SDK ERROR] Mode: ${turn.mode}`)
      if (chunk.debugInfo) {
        console.error(`[SDK ERROR] Debug info:`, JSON.stringify(chunk.debugInfo, null, 2))
      }
      console.error(`[SDK ERROR] Full chunk:`, JSON.stringify(chunk, null, 2))
      console.error(`[SDK ERROR] ========================================`)

      // Build detailed error string for copying (available for ALL errors)
      const errorDetails = [
        `Error: ${chunk.errorText || "Unknown error"}`,
        `Category: ${category}`,
        `Chat ID: ${chatId}`,
        `SubChat ID: ${subChatId}`,
        `CWD: ${this.config.cwd}`,
        `Mode: ${turn.mode}`,
        `Timestamp: ${new Date().toISOString()}`,
        chunk.debugInfo ? `Debug Info: ${JSON.stringify(chunk.debugInfo, null, 2)}` : null,
      ].filter(Boolean).join("\n")

      const config = errorToastConfig()[category]
      const title = config?.title || translate("chat.ipcError.fallbackTitle")
      // For auth/API key failures, prefer original backend error to aid debugging
      const preferOriginalError =
        category === "AUTH_FAILURE" ||
        category === "INVALID_API_KEY_SDK" ||
        category === "INVALID_API_KEY"
      const rawDescription = preferOriginalError
        ? chunk.errorText || config?.description || translate("chat.ipcError.unexpected")
        : config?.description || chunk.errorText || translate("chat.ipcError.unexpected")
      const description = rawDescription.length > 300
        ? rawDescription.slice(0, 300) + "..."
        : rawDescription

      toast.error(title, {
        description,
        duration: 12000,
        action: {
          label: translate("chat.ipcError.copyError"),
          onClick: () => {
            navigator.clipboard.writeText(errorDetails)
            toast.success(translate("chat.ipcError.errorCopied"))
          },
        },
      })
    }

    if (chunk.type === "finish") this.log("finish")
    return chunk
  }
}
