import { type ProviderAvailabilitySnapshot } from "../../../../shared/provider-policy"
import { isOpenAICompatibleProviderId } from "../../../../shared/openai-compatible"
import { selectableChatProviders, resolveChatProviderForNewWork, type ChatProviderId } from "./chat-provider"

export interface ProviderSelectionState {
  selectableProviderIds: ChatProviderId[]
  selectedProviderId: ChatProviderId | null
  requiresSetup: boolean
}

export function buildProviderSelectionState(
  snapshot: ProviderAvailabilitySnapshot | null | undefined,
  preferredProvider: ChatProviderId | null | undefined,
): ProviderSelectionState {
  const selectableProviderIds = selectableChatProviders(snapshot ?? undefined)
  return {
    selectableProviderIds,
    selectedProviderId: resolveChatProviderForNewWork(
      preferredProvider,
      snapshot ?? undefined,
    ),
    requiresSetup: Boolean(snapshot) && selectableProviderIds.length === 0,
  }
}

export function getNewChatModel(
  provider: ChatProviderId,
  models: {
    claudeModelId?: string
    codexModelId: string
    codexThinking: string
    cursorModel?: string
    customModel?: string
    openAICompatibleModel?: string
    /** The model picked for an ACP agent on its own models (Antigravity, Grok, an owner's agent). */
    acpModel?: string
  },
): string | undefined {
  if (provider.startsWith("acp:")) return models.acpModel || undefined
  if (isOpenAICompatibleProviderId(provider)) return models.openAICompatibleModel || undefined
  // Kimi selects its model through its own CLI/account configuration.
  if (provider === "kimi") return undefined
  if (provider === "codex") return models.codexModelId || undefined
  if (provider === "cursor") return models.cursorModel || "default[]"
  if (provider === "opencode" || provider === "qwen") return models.customModel || undefined
  return models.claudeModelId ?? "opus"
}
