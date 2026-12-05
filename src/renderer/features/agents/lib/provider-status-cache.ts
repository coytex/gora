import { getQueryKey } from "@trpc/react-query"
import { getQueryClient } from "../../../contexts/TRPCProvider"
import { trpc, trpcClient } from "../../../lib/trpc"

/** Provider status is pushed via providers.onChanged; polling isn't needed. */
export const PROVIDER_STATUS_STALE_TIME = 30_000

type ProviderStatus = Awaited<ReturnType<typeof trpcClient.providers.status.query>>

/**
 * Read provider availability from the shared React Query cache (the same entry
 * useProviderAvailability uses). Only hits IPC when the cache is empty, stale,
 * or was invalidated by providers.onChanged.
 */
export function getProviderStatusCached(): Promise<ProviderStatus> {
  const queryClient = getQueryClient()
  if (!queryClient) return trpcClient.providers.status.query()
  return queryClient.fetchQuery({
    queryKey: getQueryKey(trpc.providers.status, undefined, "query"),
    queryFn: () => trpcClient.providers.status.query(),
    staleTime: PROVIDER_STATUS_STALE_TIME,
  }) as Promise<ProviderStatus>
}
