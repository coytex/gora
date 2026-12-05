import { isProjectTaskProvider } from "../project-orchestrator/types"

/**
 * The engine a typed line runs on in a chat that is no project task: the sub-chat's own provider and model, or, when its provider is not
 * one tasks run on, the configured one with ITS model (never the old provider's model id on another provider).
 */
export function engineForPlainChatTurn(sub: { provider: string | null; model: string | null }, configured: { provider: string; modelId?: string | null } | null): { provider: string; model: string | null } | null {
  if (isProjectTaskProvider(sub.provider)) return { provider: sub.provider, model: sub.model }
  if (configured && isProjectTaskProvider(configured.provider)) return { provider: configured.provider, model: configured.modelId ?? null }
  return null
}
