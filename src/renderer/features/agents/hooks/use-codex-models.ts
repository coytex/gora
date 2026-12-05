import { trpc } from "../../../lib/trpc"
import { useProviderAvailability } from "./use-provider-availability"

/** Account-advertised exact ACP IDs; a missing catalogue never becomes a static list. */
export function useCodexModels(requested = true) {
  const availability = useProviderAvailability()
  const enabled = requested && availability.data?.providers?.codex?.available === true
  const query = trpc.codex.models.useQuery(undefined, {
    enabled,
    staleTime: 30_000,
    retry: false,
  })
  const error = enabled ? query.error?.message ?? null : null
  const ready = enabled && query.isSuccess && !query.isFetching && !error
  return {
    models: ready ? query.data?.models ?? [] : [],
    defaultModelId: ready ? query.data?.defaultModelId ?? null : null,
    isLoading: requested && availability.isLoading || (enabled && query.isLoading),
    isFetching: enabled && query.isFetching,
    isReady: ready,
    error,
    retry: async () => { await query.refetch() },
  }
}
