import { useEffect, useRef } from "react"
import { trpc } from "../../../../lib/trpc"
import type { ShotItem } from "./build-model"

/**
 * The pictures attached to one screen (`design.screenShots`, newest first; each `url` is a `gora-asset://` address). Asked only for a
 * screen the pipeline says has some, and asked again when the pipeline's count or its thumbnail changes (a picture was added or
 * replaced), so a card never shows a stale set and a screen without pictures costs no request.
 */
export function useScreenShots(projectId: string, screen: string, expected: { count: number; version?: string }) {
  const query = trpc.design.screenShots.useQuery({ projectId, screen }, { enabled: expected.count > 0, staleTime: 15_000, refetchOnWindowFocus: false })
  const seen = useRef<string | null>(null)
  const stamp = `${expected.count}|${expected.version ?? ""}`
  useEffect(() => {
    if (seen.current !== null && seen.current !== stamp && expected.count > 0) void query.refetch()
    seen.current = stamp
    // `query.refetch` is stable; the stamp is what changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp])
  const shots: ShotItem[] = expected.count > 0 ? ((query.data as ShotItem[] | undefined) ?? []) : []
  return { shots, loading: expected.count > 0 && query.isLoading, error: expected.count > 0 && query.isError, loaded: expected.count === 0 || !!query.data }
}
