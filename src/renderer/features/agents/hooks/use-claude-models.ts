import { useMemo } from "react"
import { trpc } from "../../../lib/trpc"
import { claudeCatalogOptions } from "../lib/claude-model-catalog"
import { useProviderAvailability } from "./use-provider-availability"

/** Shared account catalog. Custom endpoints keep their own selectors. */
export function useClaudeModels() {
  const availability = useProviderAvailability()
  const enabled = availability.data?.providers["claude-code"].available === true && !availability.data.customModel
  // React Query deduplicates/caches this shared request. An explicit refetch must
  // bypass the process-side cache so Retry really retries the account catalog.
  const query = trpc.claude.models.useQuery({ refresh: true }, {
    enabled,
    staleTime: 30_000,
    retry: false,
  })
  const error = enabled ? query.error?.message ?? null : null
  const models = useMemo(
    () => claudeCatalogOptions(enabled && !query.isFetching ? query.data?.models : undefined, error),
    [enabled, query.data?.models, query.isFetching, error],
  )
  return {
    models,
    defaultModelId: enabled && !query.isFetching && !error ? query.data?.defaultModelId ?? null : null,
    isLoading: availability.isLoading || (enabled && query.isLoading),
    isFetching: enabled && query.isFetching,
    isReady: enabled && query.isSuccess && !query.isFetching && !error,
    error,
    retry: async () => { await query.refetch() },
  }
}
