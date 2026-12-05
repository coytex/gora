import { useMemo } from "react"
import { useAtom } from "jotai"
import { trpc } from "../../../lib/trpc"
import { acpAgentModelAtom } from "../../../lib/atoms"
import { PROVIDER_STATUS_STALE_TIME } from "../lib/provider-status-cache"
import { useProviderStatusSource } from "./use-provider-availability"
import type { AcpChatAgent, AcpChatModel } from "../../../../shared/acp-chat-agents"

/** Every ACP agent a chat can run on, with how ready it is (not installed, signed out, ready) and the models it last listed. */
export function useAcpChatAgents(enabled = true) {
  const source = useProviderStatusSource()
  return trpc.acpSpecs.chatAgents.useQuery(undefined, {
    staleTime: PROVIDER_STATUS_STALE_TIME,
    enabled: enabled && (source.kind === "local" || source.connected),
    retry: false,
  })
}

/**
 * The model list and the chosen model of one ACP agent. Opening the picker on an agent whose list is empty asks the
 * agent once (no prompt is sent); the cached list shows at once.
 */
export function useAcpAgentModels(agent: AcpChatAgent | undefined, active: boolean) {
  const [selections, setSelections] = useAtom(acpAgentModelAtom)
  const ready = Boolean(agent && (agent.state === "ready" || agent.state === "unverified"))
  const discovered = trpc.acpSpecs.models.useQuery({ id: agent?.providerId ?? "" }, {
    enabled: active && ready && Boolean(agent),
    staleTime: 5 * 60_000,
    retry: false,
  })
  const models = useMemo<AcpChatModel[]>(() => {
    const fresh = discovered.data?.models ?? []
    return fresh.length ? fresh : agent?.models ?? []
  }, [discovered.data?.models, agent?.models])
  const defaultModelId = discovered.data?.defaultModelId ?? agent?.defaultModelId ?? null
  const chosen = agent ? selections[agent.providerId] ?? "" : ""
  const select = (modelId: string) => {
    if (!agent) return
    setSelections((previous) => {
      const next = { ...previous }
      if (modelId) next[agent.providerId] = modelId
      else delete next[agent.providerId]
      return next
    })
  }
  return { models, defaultModelId, chosen, select, loading: discovered.isFetching && models.length === 0 }
}
