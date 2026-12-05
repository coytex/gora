import { isEngineAnswer } from "../../../../../shared/service-jobs"
import { translate } from "../../../../lib/i18n"
import { toast } from "sonner"
import { normalizeCodexStreamChunk } from "../../../../../shared/codex-tool-normalizer"
import { codexLoginModalOpenAtom, sessionInfoAtom } from "../../../../lib/atoms"
import { appStore } from "../../../../lib/jotai-store"
import { withSubChatSessionInfo } from "../../../../lib/session-info"
import { trpcClient } from "../../../../lib/trpc"
import { getProviderStatusCached } from "../provider-status-cache"
import type { RunViewerControls } from "../run-replay"
import { pendingAuthRetryMessageAtom, subChatCodexModelIdAtomFamily, subChatCodexThinkingAtomFamily } from "../../atoms"
import { resolveCodexModelId } from "../codex-model-catalog"
import { turnReasoning } from "../chat-reasoning"
import type { AgentMessageMetadata } from "../../ui/agent-message-usage"
import { assertLegacySubagentProfile, captureLegacyForTurn, legacySelectionForTurn } from "./legacy-turn"
import { isQuestionChunk, trackQuestionChunk } from "./question-chunks"
import {
  RunChatTransport,
  type PreparedTurn,
  type RunChatTransportConfig,
  type TurnContext,
  type UIMessageChunk,
} from "./run-chat-transport"

export type ACPChatTransportConfig = RunChatTransportConfig & {
  provider: "codex"
}

// When a sub-chat hits auth-error, force one fresh Codex ACP session on next send.
const forceFreshSessionSubChats = new Set<string>()

// Force a brand-new Codex session on the sub-chat's next turn (e.g. after
// switching provider in-place so it won't resume a foreign engine's session).
export function forceFreshCodexSession(subChatId: string): void {
  forceFreshSessionSubChats.add(subChatId)
}

async function resolveCodexCredentialsForAuthError(): Promise<{
  hasApiKey: boolean
  hasSubscription: boolean
  hasAny: boolean
}> {
  try {
    const status = await trpcClient.providers.status.query()
    const codex = status.providers.codex
    return {
      hasApiKey: codex.credentialSource === "settings",
      hasSubscription: codex.credentialSource === "cli",
      hasAny: codex.available,
    }
  } catch {
    return { hasApiKey: false, hasSubscription: false, hasAny: false }
  }
}

async function getSelectedCodexModel(subChatId: string): Promise<string> {
  const selectedModelId = appStore.get(subChatCodexModelIdAtomFamily(subChatId)).trim()
  const selectedThinking = appStore.get(subChatCodexThinkingAtomFamily(subChatId))
  try {
    const catalog = await trpcClient.codex.models.query()
    return resolveCodexModelId(selectedModelId, selectedThinking, catalog.models, catalog.defaultModelId)
  } catch {
    // A discovery outage cannot change the user's model or invent an effort ID.
    // Empty means the Codex account's own default, as in the server contract.
    return selectedModelId
  }
}

/** Codex turns over ACP, run by the main process. */
export class ACPChatTransport extends RunChatTransport<ACPChatTransportConfig> {
  readonly provider = "codex" as const
  protected readonly tag = "codex"

  protected onTurnStart(turn: TurnContext): void {
    captureLegacyForTurn(turn)
  }

  protected async prepareTurn(turn: TurnContext): Promise<PreparedTurn> {
    const { subChatId, chatId, cwd, projectPath } = this.config
    const lastAssistant = [...turn.messages].reverse().find(isEngineAnswer)
    const sessionId = (lastAssistant?.metadata as AgentMessageMetadata | undefined)?.sessionId

    const forceNewSession = forceFreshSessionSubChats.delete(subChatId)
    turn.forceNewSession = forceNewSession

    const availability = await getProviderStatusCached()
    if (!availability.providers.codex.available) {
      throw new Error(
        availability.providers.codex.detail ||
          "Codex is unavailable. Configure it in Settings → Providers.",
      )
    }
    const legacySubagentSelection = await legacySelectionForTurn(turn, availability)
    const selectedModel = await getSelectedCodexModel(subChatId)
    assertLegacySubagentProfile(legacySubagentSelection)
    turn.abortSignal?.throwIfAborted()
    // Pin the choice only when sending, never as a side effect of catalogue
    // hydration. Later new-chat defaults must not change this conversation.
    appStore.set(subChatCodexModelIdAtomFamily(subChatId), selectedModel)
    const ultra = turnReasoning(subChatId, "codex")?.ultra === true && !/\[ultra\]$/.test(selectedModel)

    // `runId` is the per-turn id the engine records as `runs.id`.
    return {
      input: {
        legacySubagentSelection,
        subChatId,
        chatId,
        runId: crypto.randomUUID(),
        prompt: turn.prompt,
        documentContext: this.config.documentContext?.(),
        cwd,
        ...(projectPath ? { projectPath } : {}),
        model: selectedModel,
        mode: turn.mode,
        ...(sessionId ? { sessionId } : {}),
        ...(forceNewSession ? { forceNewSession: true } : {}),
        ...(turn.images.length > 0 ? { images: turn.images } : {}),
        // The level is in the model id; only a fan-out «Ультракод» (no `[ultra]` variant) travels here.
        ...(ultra ? { reasoning: { level: null, ultra: true } } : {}),
      },
    }
  }

  /** Per-chunk side effects of a Codex stream. Returns the chunk to enqueue or null. */
  protected transformChunk(chunk: UIMessageChunk, viewer: RunViewerControls, turn: TurnContext): UIMessageChunk | null {
    const { subChatId } = this.config

    // A question of the agent to the owner: the dialog, not a message part.
    if (isQuestionChunk(chunk)) {
      trackQuestionChunk(chunk, { subChatId, chatId: this.config.chatId })
      return null
    }

    if (chunk.type === "session-init") {
      appStore.set(sessionInfoAtom, (previous) => withSubChatSessionInfo(previous, subChatId, {
        tools: chunk.tools || [],
        mcpServers: chunk.mcpServers || [],
        plugins: chunk.plugins || [],
        skills: chunk.skills || [],
      }))
    }

    if (chunk.type === "auth-error") {
      forceFreshSessionSubChats.add(subChatId)

      void (async () => {
        const credentials = await resolveCodexCredentialsForAuthError()
        // A replayed run has no prompt here: the login modal alone, no auto-retry.
        const shouldAutoRetryOnce = credentials.hasAny && !turn.forceNewSession && !!turn.prompt

        if (turn.prompt) {
          appStore.set(pendingAuthRetryMessageAtom, {
            subChatId,
            provider: "codex",
            prompt: turn.prompt,
            ...(turn.images.length > 0 && { images: turn.images }),
            readyToRetry: shouldAutoRetryOnce,
          })
        }

        if (!credentials.hasAny) {
          appStore.set(codexLoginModalOpenAtom, true)
        } else if (!shouldAutoRetryOnce) {
          toast.error(translate("chat.codexError.loginFailed"), {
            description: credentials.hasApiKey
              ? translate("chat.codexError.keyRejected")
              : translate("chat.codexError.subscriptionFailed"),
          })
        }
      })()

      this.cleanup()

      // Force stream status reset so retry can start once auth succeeds.
      viewer.fail(new Error("Codex authentication required"))
      return null
    }

    if (chunk.type === "error") {
      toast.error(translate("chat.codexError.title"), {
        description: chunk.errorText || translate("chat.codexError.unexpected"),
      })
    }

    return normalizeCodexStreamChunk(chunk) as UIMessageChunk
  }

  protected onAttachFailure(error: unknown): void {
    toast.error(translate("chat.codexError.requestFailed"), {
      description: error instanceof Error ? error.message : String(error),
    })
  }

  cleanup(): void {
    void trpcClient.codex.cleanup.mutate({ subChatId: this.config.subChatId }).catch(() => {
      // No-op
    })
  }
}
