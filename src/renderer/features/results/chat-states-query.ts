/**
 * Options of `results.chatStates` (which chats wait for the owner's look at a result). Both readers (the projects
 * section and the work-projects hook) share one cache entry, so they share one definition. The 10 s tick runs only
 * while the window is visible (query-pausing) and one refetch happens when it regains focus or visibility.
 */
export const CHAT_STATES_QUERY_OPTIONS = {
  retry: false,
  refetchInterval: 10_000,
  refetchIntervalInBackground: false,
  refetchOnWindowFocus: true,
  staleTime: 5_000,
} as const
