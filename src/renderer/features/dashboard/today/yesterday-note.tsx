"use client"

import { useState } from "react"
import { useT } from "../../../lib/i18n"
import { TextLink, TodaySection } from "./section"
import { RevealToggle, useDiaryPrivacy } from "./marginalia"
import { indexCells, yesterdayYmd, type DayAnalyticsResult } from "../analytics/analytics-helpers"
import { useAnalyticsActions, useDayAnalytics } from "../analytics/use-day-analytics"

/**
 * «Вчера» — yesterday's analysis in the margin: the indices the model could
 * judge and the summary (blurred like the diary quote — it is drawn from the
 * diary; the advice lives in «Совет»). Missing → «Собрать»; a failure
 * says why. Nothing to analyse → the block is not shown.
 */
export function YesterdayNote({ now, onOpen }: { now: Date; onOpen: (date: string) => void }) {
  const t = useT()
  const date = yesterdayYmd(now)
  const query = useDayAnalytics(date)
  const { generate } = useAnalyticsActions()
  const { revealed, toggleReveal } = useDiaryPrivacy()
  const [error, setError] = useState<string | null>(null)
  const result = query.data

  if (query.isLoading || query.isError || !result || result.status === "empty") return null

  const collect = () => {
    setError(null)
    generate.mutate(
      { date },
      {
        onSuccess: (r) => {
          const res = r as DayAnalyticsResult
          if (res.status === "error") setError(res.error)
        },
        onError: (err) => setError(t("hub.yesterday.unavailable", { message: err.message })),
      },
    )
  }

  if (result.status !== "ready") {
    return (
      <TodaySection title={t("common.yesterday")} onOpen={() => onOpen(date)}>
        <p className="today-yday-state">
          {generate.isPending ? t("hub.yesterday.collecting") : error ?? t("hub.yesterday.notCollected")}
        </p>
        {generate.isPending ? null : (
          <div className="today-yday-actions">
            <TextLink onClick={collect}>{error ? t("common.retry") : t("hub.yesterday.collect")}</TextLink>
          </div>
        )}
      </TodaySection>
    )
  }

  const { analytics } = result
  const cells = indexCells(analytics.indices)
  const summary = <p className="today-yday-summary">{analytics.summary}</p>
  return (
    <TodaySection title={t("common.yesterday")} onOpen={() => onOpen(date)} meta={<RevealToggle revealed={revealed} onToggle={toggleReveal} />}>
      {cells.length ? (
        <dl className="today-yday-indices">
          {cells.map((c) => (
            <div key={c.key} className="today-yday-index">
              <dd className="today-yday-value">{c.value}</dd>
              <dt className="today-yday-label">{c.label}</dt>
            </div>
          ))}
        </dl>
      ) : null}
      <div className={revealed ? undefined : "today-veil"}>{summary}</div>
    </TodaySection>
  )
}
