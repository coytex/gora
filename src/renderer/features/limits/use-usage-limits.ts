import { useEffect, useState } from "react"
import { trpc } from "../../lib/trpc"

export { openLimitsSettings } from "./open-limits"

/** `limits.overview`, kept live by `limits:changed` (and refetched after a missed-events resync). */
export function useUsageLimits() {
  const utils = trpc.useUtils()
  const query = trpc.limits.overview.useQuery(undefined, { staleTime: 60_000, refetchInterval: 5 * 60_000, refetchOnWindowFocus: false })
  useEffect(() => window.desktopApi?.onLimitsChanged?.((overview) => utils.limits.overview.setData(undefined, overview)), [utils])
  useEffect(() => window.desktopApi?.onRuntimeEventsResync?.(() => void utils.limits.overview.invalidate()), [utils])
  return query
}

/** A clock for "resets in …" that moves while the page is open. */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs])
  return now
}
