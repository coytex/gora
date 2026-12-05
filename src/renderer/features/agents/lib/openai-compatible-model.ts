import { atomWithStorage } from "jotai/utils"
import type { PublicOpenAICompatibleProvider, OpenAICompatibleProviderId } from "../../../../shared/openai-compatible"

/** Each endpoint and conversation keeps its own exact model ID. No credentials here. */
export const openAICompatibleModelIdsAtom = atomWithStorage<Record<string, string>>(
  "agents:openai-compatible-models", {}, undefined, { getOnInit: true },
)

export const openAICompatibleModelKey = (providerId: OpenAICompatibleProviderId, subChatId = "") => JSON.stringify([providerId, subChatId])

export function resolveOpenAICompatibleModel(
  selections: Record<string, string>, provider: PublicOpenAICompatibleProvider, subChatId = "",
  catalog: Array<{ id: string }> = [], restoredModel?: string,
): string {
  return selections[openAICompatibleModelKey(provider.id, subChatId)]
    || restoredModel
    || selections[openAICompatibleModelKey(provider.id)]
    || provider.defaultModel
    || provider.models[0]
    || catalog[0]?.id
    || ""
}

export function latestOpenAICompatibleModel(messages: readonly { role: string; metadata?: unknown }[], providerId: OpenAICompatibleProviderId): string | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const metadata = messages[index].metadata as { provider?: unknown; model?: unknown } | undefined
    if ((messages[index].role === "assistant" || messages[index].role === "user") && metadata?.provider === providerId && typeof metadata.model === "string" && metadata.model.trim()) return metadata.model
  }
}
