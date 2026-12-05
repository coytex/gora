import { trpc } from "../../../lib/trpc"
import { isCustomAcpProviderId } from "../../../../shared/custom-acp"
import { claudeReasoningFallback, type ReasoningCapability } from "../../../../shared/model-config"
import { isOpenAICompatibleProviderId } from "../../../../shared/openai-compatible"

/**
 * The reasoning levels the composer can offer for the selected provider and
 * model — only what it really takes: Claude's CLI effort levels for that
 * model, Kimi's ACP `thinking` values, a local template's Вкл/Выкл. Codex
 * levels come from its exact ids (the picker reads them itself). Null: no control.
 */
export function useReasoningCapability(input: {
  provider: string
  claudeModel?: { id: string; reasoning?: ReasoningCapability } | null
  /** A custom endpoint (OpenRouter, own proxy) behind Claude Code: its levels are unknown. */
  claudeCustom?: boolean
  localModelId?: string | null
}): ReasoningCapability | null {
  const { provider } = input
  const acp = provider === "kimi" || provider === "opencode" || provider === "qwen" || isCustomAcpProviderId(provider)
  const acpOptions = trpc.acpEngine.reasoningOptions.useQuery({ engine: provider as never }, { enabled: acp, staleTime: 60_000, retry: false })
  const local = isOpenAICompatibleProviderId(provider)
  const catalog = trpc.models.catalog.useQuery(undefined, { enabled: local, staleTime: 5 * 60_000, retry: false })
  if (provider === "claude-code") {
    if (input.claudeCustom || !input.claudeModel) return null
    return input.claudeModel.reasoning ?? claudeReasoningFallback(input.claudeModel.id)
  }
  if (acp) return acpOptions.data?.reasoning ?? null
  if (local) {
    const entry = catalog.data?.providers.find((p) => p.id === provider)
    const model = entry?.models.find((m) => m.id === input.localModelId) ?? (input.localModelId ? null : entry?.models[0])
    return model?.reasoning ?? null
  }
  return null
}
