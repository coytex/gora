/**
 * The ACP agents a chat can run on, as the pickers see them: the registry (OpenCode, Qwen Code, Antigravity, Grok) and
 * the owner's own `acp:<id>` agents, each with how ready it is. Files and the capability cache only: nothing is started.
 * One reading for `providers.status` (the snapshot the chat gate reads) and `acpSpecs.chatAgents` (the picker's list).
 */
import { acpChatAgentState, type AcpChatAgent, type AcpChatModel } from "../../../shared/acp-chat-agents"
import { listCodingAcpAgents } from "../custom-acp-agents"
import { specAvailability } from "./availability"
import { readAcpCaps } from "./capabilities"
import { ACP_SPECS } from "./specs"

export function cachedAcpModels(providerId: string): { models: AcpChatModel[]; defaultModelId: string | null } {
  const caps = readAcpCaps(providerId)
  return {
    models: (caps?.models ?? []).map((model) => {
      const reasoning = model.reasoning ?? caps?.reasoning ?? undefined
      return { id: model.id, name: model.name || model.id, ...(reasoning ? { reasoning } : {}) }
    }),
    defaultModelId: caps?.defaultModelId ?? null,
  }
}

export function listChatAcpAgents(options: { openRouter: boolean }): AcpChatAgent[] {
  const specs = ACP_SPECS.map((spec): AcpChatAgent => {
    const state = specAvailability(spec, { openRouter: options.openRouter })
    return {
      providerId: spec.providerId, label: spec.label, brand: spec.brand, kind: "spec",
      state: acpChatAgentState(state), available: state.available, detail: state.detail, ...cachedAcpModels(spec.providerId),
    }
  })
  // The registry ids and the local-model wrappers are listed elsewhere; these are the owner's own.
  const own = listCodingAcpAgents().custom
    .filter((agent) => agent.template !== "acp-spec" && agent.enabled)
    .map((agent): AcpChatAgent => ({
      providerId: agent.providerId, label: agent.label, brand: "", kind: "custom",
      state: acpChatAgentState({ installed: agent.installed, available: agent.available }), available: agent.available, detail: agent.detail,
      ...cachedAcpModels(agent.providerId),
    }))
  return [...specs, ...own]
}
