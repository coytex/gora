import { refreshClaudeModelCatalog } from "../lib/claude-model-catalog-cache"
import { trpc } from "../../../lib/trpc"
import { useRuntimeTarget, type RuntimeTargetStatus } from "../../../lib/runtime-target"
import { PROVIDER_STATUS_STALE_TIME } from "../lib/provider-status-cache"

/**
 * Where `providers.status` is answered (server-runtime S17). The main-process
 * facade forwards it to the server in server mode, so the snapshot always
 * describes the ACTIVE target; a CLI installed on this Mac is never evidence
 * for the server. While a server target is not connected there is no honest
 * answer, so the query is not run and no stale or local value stands in.
 */
export type ProviderStatusSource =
  | { kind: "local" }
  | { kind: "server"; serverId: string | null; profileId: string | null; connected: boolean }

export function providerStatusSource(
  target: Pick<RuntimeTargetStatus, "kind" | "serverId" | "profileId" | "status"> | null,
): ProviderStatusSource {
  if (!target || target.kind !== "server") return { kind: "local" }
  return {
    kind: "server",
    serverId: target.serverId,
    profileId: target.profileId,
    connected: target.status === "connected",
  }
}

export function useProviderStatusSource(): ProviderStatusSource {
  return providerStatusSource(useRuntimeTarget().target)
}

export function useProviderAvailability() {
  const source = useProviderStatusSource()
  return trpc.providers.status.useQuery(undefined, {
    staleTime: PROVIDER_STATUS_STALE_TIME,
    enabled: source.kind === "local" || source.connected,
  })
}

/**
 * Single app-wide providers.onChanged subscription. Mount once (App) — every
 * useProviderAvailability consumer reads the invalidated cache.
 */
export function useProviderStatusSubscription() {
  const utils = trpc.useUtils()
  trpc.providers.onChanged.useSubscription(undefined, {
    onData: () => {
      void Promise.all([
        utils.providers.status.invalidate(),
        refreshClaudeModelCatalog(utils.claude.models),
        utils.acpEngine.cursorModels.invalidate(),
        utils.acpSpecs.chatAgents.invalidate(),
        utils.codex.models.cancel().then(() => utils.codex.models.invalidate()),
        utils.openaiCompatible.list.invalidate(),
        utils.openaiCompatible.models.cancel().then(() => utils.openaiCompatible.models.invalidate()),
      ])
    },
  })
}
