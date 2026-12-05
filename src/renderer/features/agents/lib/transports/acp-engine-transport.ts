import { isEngineAnswer } from "../../../../../shared/service-jobs"
import { translate } from "../../../../lib/i18n"
import { turnReasoning } from "../chat-reasoning"
import { toast } from "sonner"
import { normalizeAcpMcpStreamChunk } from "../../../../../shared/acp-mcp-tool-normalizer"
import { isCustomAcpProviderId, type CustomAcpProviderId } from "../../../../../shared/custom-acp"
import { acpAgentModelAtom, cursorModelAtom } from "../../../../lib/atoms"
import { appStore } from "../../../../lib/jotai-store"
import { trpcClient } from "../../../../lib/trpc"
import { getProviderStatusCached } from "../provider-status-cache"
import { usesOwnAcpModels } from "../acp-agent-route"
import type { RunViewerControls } from "../run-replay"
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

export type AcpEngineId = "opencode" | "qwen" | "cursor" | "kimi"
/** Built-in engine or a user-defined ACP agent (`acp:<id>`). */
export type AnyAcpEngineId = AcpEngineId | CustomAcpProviderId

export const ACP_ENGINE_IDS: readonly AcpEngineId[] = ["opencode", "qwen", "cursor", "kimi"]

export function isAcpEngineId(value: unknown): value is AcpEngineId {
  return typeof value === "string" && (ACP_ENGINE_IDS as readonly string[]).includes(value)
}

const ENGINE_LABEL: Record<AcpEngineId, string> = {
  opencode: "OpenCode",
  qwen: "Qwen Code",
  cursor: "Cursor CLI",
  kimi: "Kimi",
}

// Engines driven by Cursor's own login/models rather than OpenRouter.
const NON_OPENROUTER_ENGINES: AcpEngineId[] = ["cursor", "kimi"]

// Sub-chats that must start a brand-new engine session on their next turn
// (e.g. after switching provider in-place). Consumed once per switch so the
// new engine doesn't try to resume the previous engine's foreign session.
const forceFreshSessionSubChats = new Set<string>()
export function forceFreshAcpEngineSession(subChatId: string): void {
  forceFreshSessionSubChats.add(subChatId)
}

export type AcpEngineTransportConfig = RunChatTransportConfig & {
  engine: AnyAcpEngineId
}

function engineLabelOf(engine: AnyAcpEngineId): string {
  return isCustomAcpProviderId(engine) ? engine : ENGINE_LABEL[engine]
}

/**
 * Open-source ACP engines (OpenCode, Qwen Code), Cursor / Kimi CLIs and custom
 * ACP agents, streaming into the main chat exactly like Codex. OpenRouter
 * engines route through the user's configured OpenRouter credentials.
 */
export class AcpEngineChatTransport extends RunChatTransport<AcpEngineTransportConfig> {
  readonly engine: AnyAcpEngineId
  readonly provider: string
  protected readonly tag: string

  constructor(config: AcpEngineTransportConfig) {
    super(config)
    this.engine = config.engine
    this.provider = config.engine
    this.tag = `acp:${config.engine}`
  }

  /** Every ACP agent is a selectable provider now (Antigravity, Grok, the owner's own), so a switch to one is pinned like the rest. */
  protected get pinsProvider(): boolean {
    return true
  }

  protected onTurnStart(turn: TurnContext): void {
    captureLegacyForTurn(turn)
  }

  protected async prepareTurn(turn: TurnContext): Promise<PreparedTurn> {
    const { subChatId, chatId, cwd, projectPath } = this.config
    const lastAssistant = [...turn.messages].reverse().find(isEngineAnswer)
    const sessionId = (lastAssistant?.metadata as AgentMessageMetadata | undefined)?.sessionId
    const forceNewSession = forceFreshSessionSubChats.delete(subChatId)
    turn.forceNewSession = forceNewSession

    const engine = this.engine
    const isCustom = isCustomAcpProviderId(engine)
    const isCursor = isCustom || NON_OPENROUTER_ENGINES.includes(engine as AcpEngineId)
    const availability = await getProviderStatusCached()
    // Custom ACP agents are checked by the main process on every turn.
    const providerStatus = isCustom
      ? { available: true, detail: null as string | null }
      : availability.providers[engine as AcpEngineId]
    const model = availability.customModel?.model.trim() ?? ""
    const storedCursorModel = appStore.get(cursorModelAtom).trim()
    // Normalize legacy/invalid ids to the ACP "Auto" id. The backend also
    // normalizes, but keeping metadata consistent here avoids stale display.
    const cursorModel =
      !storedCursorModel || storedCursorModel === "auto" || storedCursorModel === "default"
        ? "default[]"
        : storedCursorModel
    const engineLabel = engineLabelOf(engine)
    // The agent's own models: the one picked in the model list (none = the agent's own default); no OpenRouter involved.
    const ownModels = usesOwnAcpModels(engine, availability)
    const ownModel = ownModels ? (appStore.get(acpAgentModelAtom)[engine] ?? "").trim() : ""

    if (!providerStatus.available) {
      throw new Error(
        providerStatus.detail || `${engineLabel} is unavailable. Configure it in Settings → Providers.`,
      )
    }

    // Preconditions that never reach the runtime: error + finish, as before.
    const refuse = (title: string, description: string, errorText: string): PreparedTurn => {
      toast.error(title, { description })
      return {
        stream: new ReadableStream<UIMessageChunk>({
          start: (controller) => {
            controller.enqueue({ type: "error", errorText })
            controller.enqueue({ type: "finish" })
            controller.close()
          },
        }),
      }
    }
    if (isCursor) {
      if (!providerStatus.available) {
        return refuse(
          `${engineLabel} is unavailable`,
          engine === "kimi" ? "Install Kimi CLI and run /login in a terminal." : "Configure Cursor in Settings → Providers.",
          providerStatus.detail || "Cursor is unavailable.",
        )
      }
    } else if (!model && !ownModels) {
      return refuse(
        `${engineLabel} needs OpenRouter`,
        "Add an OpenRouter API key and pick a model to use this engine.",
        "OpenRouter is not configured.",
      )
    }

    const legacySubagentSelection = await legacySelectionForTurn(turn, availability)
    turn.abortSignal?.throwIfAborted()
    assertLegacySubagentProfile(legacySubagentSelection)
    const reasoning = turnReasoning(subChatId, engine)

    // `runId` is the per-turn id the engine records as `runs.id`;
    // `runs.provider` is the engine id.
    return {
      input: {
        legacySubagentSelection,
        subChatId,
        chatId,
        runId: crypto.randomUUID(),
        prompt: turn.prompt,
        documentContext: this.config.documentContext?.(),
        ...(engine === "kimi" ? {} : ownModels ? (ownModel ? { model: ownModel } : {}) : isCursor ? { model: cursorModel } : { model }),
        cwd,
        ...(projectPath ? { projectPath } : {}),
        mode: turn.mode,
        ...(!forceNewSession && sessionId ? { sessionId } : {}),
        ...(forceNewSession ? { forceNewSession: true } : {}),
        ...(turn.images.length > 0 ? { images: turn.images } : {}),
        // Kimi: its ACP `thinking` level; «Ультракод» = the deepest level + Gora's fan-out guide.
        ...(reasoning ? { reasoning } : {}),
      },
    }
  }

  protected transformChunk(chunk: UIMessageChunk, _viewer: RunViewerControls): UIMessageChunk | null {
    // A question of the agent to the owner (AskUserQuestion, plan approval): the dialog, not a message part.
    if (isQuestionChunk(chunk)) {
      trackQuestionChunk(chunk, { subChatId: this.config.subChatId, chatId: this.config.chatId })
      return null
    }
    if (chunk.type === "error") {
      toast.error(translate("chat.engineError.title", { engine: engineLabelOf(this.engine) }), {
        description: chunk.errorText || translate("chat.engineError.unexpected"),
      })
    }
    return normalizeAcpMcpStreamChunk(chunk) as UIMessageChunk
  }

  protected onAttachFailure(error: unknown): void {
    toast.error(translate("chat.engineError.requestFailed", { engine: engineLabelOf(this.engine) }), {
      description: error instanceof Error ? error.message : String(error),
    })
  }

  cleanup(): void {
    void trpcClient.acpEngine.cleanup.mutate({ subChatId: this.config.subChatId }).catch(() => {
      // No-op
    })
  }
}
