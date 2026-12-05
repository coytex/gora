import { useEffect } from "react"
import { useAtom } from "jotai"
import { isOpenAICompatibleProviderId } from "../../../../shared/openai-compatible"
import { trpc } from "../../../lib/trpc"
import { useProviderAvailability } from "./use-provider-availability"
import { openAICompatibleModelIdsAtom, openAICompatibleModelKey, resolveOpenAICompatibleModel } from "../lib/openai-compatible-model"

export function useOpenAICompatibleModel(providerId: string, subChatId = "", restoredModel?: string) {
  const [selections, setSelections] = useAtom(openAICompatibleModelIdsAtom)
  const availability = useProviderAvailability()
  const provider = availability.data?.openaiCompatible?.find(item => item.id === providerId)
  const catalog = trpc.openaiCompatible.models.useQuery({ id: providerId }, {
    enabled: isOpenAICompatibleProviderId(providerId) && provider?.enabled === true,
    staleTime: 60_000, retry: false,
  })
  const modelId = provider ? resolveOpenAICompatibleModel(selections, provider, subChatId, catalog.data?.models, restoredModel) : ""
  const selectModel = (model: string) => {
    if (!isOpenAICompatibleProviderId(providerId)) return
    setSelections(previous => ({ ...previous, [openAICompatibleModelKey(providerId, subChatId)]: model }))
  }
  useEffect(() => {
    if (!provider || !modelId) return
    const key = openAICompatibleModelKey(provider.id, subChatId)
    setSelections(previous => previous[key] ? previous : { ...previous, [key]: modelId })
  }, [provider?.id, modelId, subChatId, setSelections])
  return { provider, modelId, selectModel, catalog }
}
