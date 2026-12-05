/**
 * Keep React Query honest about the server (server-runtime slice S10).
 *
 * - `runtime:events-resync`: the main-process events bridge saw a gap in the
 *   server's event stream (or the server restarted), so events that would have
 *   invalidated caches may be missing → invalidate everything.
 * - Reconnect: queries that failed with SERVER_OFFLINE stay in error state
 *   (`retry: false`); once the connection is back they are refetched.
 */
import { useEffect, useRef } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useRuntimeTarget } from "./runtime-target"

export function useRuntimeCacheResync(): void {
  const queryClient = useQueryClient()
  const { target } = useRuntimeTarget()
  const status = target?.kind === "server" ? target.status : "local"
  const previous = useRef<string>(status)
  const hadConnected = useRef(status === "connected")

  useEffect(() => {
    const was = previous.current
    previous.current = status
    if (status === "connected") {
      if (was !== "connected" && hadConnected.current) {
        console.log("[runtime-target] server reconnected; refetching queries")
        void queryClient.invalidateQueries()
      }
      hadConnected.current = true
    }
  }, [status, queryClient])

  useEffect(() => {
    return window.desktopApi?.onRuntimeEventsResync?.((payload) => {
      console.log(`[runtime-target] server events resync (${payload?.reason ?? "unknown"}); refetching queries`)
      void queryClient.invalidateQueries()
    })
  }, [queryClient])
}
