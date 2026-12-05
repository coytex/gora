import { trpc } from "../../../../lib/trpc"

/**
 * Is this device an owner's? The owner-only buttons (build tasks, accept, comment) are hidden-off for any other role; the server
 * refuses them anyway (role map + `ownerProcedure`), so this only keeps the screen from offering what would be refused.
 * `runtime.access.me` exists on a server profile; with no server (the desktop's own local profile) the call has nothing to forward
 * to and fails, and that device is the owner's own. While the answer is on its way nothing is offered.
 */
export function isOwnerAnswer(query: { data?: unknown; isError: boolean }): boolean {
  if (query.data && typeof query.data === "object") return (query.data as { isOwner?: unknown }).isOwner === true
  return query.isError
}

export function useIsOwner(): boolean {
  const me = trpc.runtimeTarget.access.me.useQuery(undefined, { retry: false, staleTime: 60_000, refetchOnWindowFocus: false })
  return isOwnerAnswer(me)
}
