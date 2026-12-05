import { translate } from "../../../lib/i18n"
import { type ChatProviderId, type ProviderAvailabilitySnapshot } from "../../../../shared/provider-policy"
import { isOpenAICompatibleProviderId } from "../../../../shared/openai-compatible"
import { isCustomAcpProviderId } from "../../../../shared/custom-acp"
import { isLocalCodingProviderId, localCodingProviderId } from "../../../../shared/local-coding"

export { type ChatProviderId, isChatProviderId, getSelectableChatProviderIds as selectableChatProviders, resolveChatProviderForNewWork } from "../../../../shared/provider-policy"

export function chatProviderStatus(snapshot: ProviderAvailabilitySnapshot | undefined, providerId: ChatProviderId) {
  // An ACP agent (Antigravity, Grok, the owner's own) is not one of the built-in providers: the snapshot lists its state.
  if (isCustomAcpProviderId(providerId)) {
    const agent = snapshot?.acpAgents?.find(item => item.id === providerId)
    if (!agent && isLocalCodingProviderId(providerId)) {
      // A local model runs as `acp:local-<connection>`; the snapshot lists the connection, not the wrapper.
      const connection = snapshot?.openaiCompatible?.find(item => localCodingProviderId(item.id) === providerId)
      return connection ? { id: providerId, label: connection.name, available: connection.enabled, detail: connection.enabled ? null : translate("chat.provider.disabled") } : undefined
    }
    return agent ? { id: agent.id, label: agent.label, available: agent.available, detail: agent.detail } : undefined
  }
  if (!isOpenAICompatibleProviderId(providerId)) return snapshot?.providers[providerId]
  const provider = snapshot?.openaiCompatible?.find(item => item.id === providerId)
  return provider ? { id: provider.id, label: provider.name, available: provider.enabled,
    detail: provider.enabled ? null : translate("chat.provider.disabled") } : undefined
}
