import { translate } from "../../../../lib/i18n"
import type { OpenAICompatibleProviderId } from "../../../../../shared/openai-compatible"
import { appStore } from "../../../../lib/jotai-store"
import { trpcClient } from "../../../../lib/trpc"
import { getProviderStatusCached } from "../provider-status-cache"
import { latestOpenAICompatibleModel, openAICompatibleModelIdsAtom, resolveOpenAICompatibleModel } from "../openai-compatible-model"
import { turnReasoning } from "../chat-reasoning"
import { RunChatTransport, type PreparedTurn, type RunChatTransportConfig, type TurnContext } from "./run-chat-transport"

export type OpenAICompatibleChatTransportConfig = RunChatTransportConfig & {
  providerId: OpenAICompatibleProviderId
}

/**
 * Viewer of an ordinary durable API run. Credentials stay in main and the
 * runtime owns execution independently of this stream; a rejected start
 * fails the stream (the Chat shows the error) instead of toasting.
 */
export class OpenAICompatibleChatTransport extends RunChatTransport<OpenAICompatibleChatTransportConfig> {
  readonly providerId: OpenAICompatibleProviderId
  readonly provider: string
  protected readonly tag: string

  constructor(config: OpenAICompatibleChatTransportConfig) {
    super(config)
    this.providerId = config.providerId
    this.provider = config.providerId
    this.tag = config.providerId
  }

  protected get startFailure(): "chunk" | "reject" {
    return "reject"
  }

  protected async prepareTurn(turn: TurnContext): Promise<PreparedTurn> {
    const { chatId, subChatId, cwd, projectPath } = this.config
    const availability = await getProviderStatusCached()
    const provider = availability.openaiCompatible?.find((item) => item.id === this.providerId)
    if (!provider?.enabled) throw new Error(translate("chat.openaiTransport.unavailable"))
    const selections = appStore.get(openAICompatibleModelIdsAtom)
    const restoredModel = latestOpenAICompatibleModel(turn.messages, this.providerId)
    let model = resolveOpenAICompatibleModel(selections, provider, subChatId, [], restoredModel)
    if (!model) {
      const catalog = await trpcClient.openaiCompatible.models.query({ id: this.providerId })
      model = resolveOpenAICompatibleModel(selections, provider, subChatId, catalog.models, restoredModel)
    }
    if (!model) throw new Error(translate("chat.openaiTransport.pickModel"))
    if (turn.abortSignal?.aborted) throw new DOMException(translate("chat.openaiTransport.stopped"), "AbortError")
    if (!turn.lastUser) throw new Error(translate("chat.openaiTransport.noRequest"))

    // The provider and client identity have one source: the runs envelope.
    return {
      input: {
        chatId,
        subChatId,
        cwd,
        ...(projectPath !== undefined ? { projectPath } : {}),
        mode: turn.mode,
        documentContext: this.config.documentContext?.(),
        model,
        runId: crypto.randomUUID(),
        prompt: turn.prompt,
        ...(turn.images.length ? { images: turn.images } : {}),
        // Вкл/Выкл for a template with enable_thinking; nothing = the template's own default.
        ...(reasoningFor(subChatId, this.providerId)),
      },
    }
  }
}

function reasoningFor(subChatId: string, providerId: string) {
  const reasoning = turnReasoning(subChatId, providerId)
  return reasoning?.level ? { reasoning: { level: reasoning.level, ultra: false } } : {}
}
