/**
 * Data layer of «Аналитика дня»: the stored day (never calls the model), the
 * dates that have analytics, and generate / regenerate with one invalidation.
 */
import { useCallback } from "react"
import { trpc } from "../../../lib/trpc"
import type { DayAnalyticsResult } from "./analytics-helpers"

export function useDayAnalytics(date: string, enabled = true) {
  const query = trpc.analytics.day.useQuery({ date }, { staleTime: 60_000, refetchOnWindowFocus: false, enabled })
  return { ...query, data: query.data as DayAnalyticsResult | undefined }
}

export function useAnalyticsDates() {
  return trpc.analytics.dates.useQuery(undefined, { staleTime: 60_000 })
}

/**
 * `generate` for a missing day, `regenerate` for a stored one. The result of
 * either is written straight into the day's cache; an error result stays
 * local (it is never stored on the server), so the page can show it with
 * «Повторить».
 */
export function useAnalyticsActions() {
  const utils = trpc.useUtils()
  const onResult = useCallback(
    (result: unknown) => {
      const r = result as DayAnalyticsResult
      if (r.status !== "error") utils.analytics.day.setData({ date: r.date }, r as never)
      void utils.analytics.dates.invalidate()
    },
    [utils],
  )
  const generate = trpc.analytics.generate.useMutation({ onSuccess: onResult })
  const regenerate = trpc.analytics.regenerate.useMutation({ onSuccess: onResult })
  return { generate, regenerate }
}
