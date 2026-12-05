/**
 * How often the Structure tab asks the server. Every one of these queries merges the whole project on a cache miss, so they
 * are slow, they stop while the window is hidden (React Query pauses them) and they refetch when the window gets focus again.
 */
export const STRUCTURE_POLL = {
  get: 15_000,
  processes: 20_000,
  map: 30_000,
  flow: 30_000,
  gaps: 60_000,
  branches: 15_000,
} as const

/** Options shared by the polled queries. */
export const structurePollOptions = (ms: number | false) => ({
  retry: false as const,
  refetchInterval: ms,
  refetchIntervalInBackground: false,
  refetchOnWindowFocus: true,
})
