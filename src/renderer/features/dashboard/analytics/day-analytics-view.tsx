"use client"

import { useEffect, useMemo, useState } from "react"
import { useAtom } from "jotai"
import { ChevronLeft, ChevronRight } from "../../../icons/gora"
import { cn } from "../../../lib/utils"
import { useIntlLocale, useT } from "../../../lib/i18n"
import { DashboardHeader } from "../dashboard-header"
import {
  dayTitle,
  indexCells,
  localYmd,
  shiftYmd,
  stripDays,
  yesterdayYmd,
  type DayAnalytics,
  type DayAnalyticsResult,
} from "./analytics-helpers"
import { useAnalyticsActions, useAnalyticsDates, useDayAnalytics } from "./use-day-analytics"
import { analyticsDateAtom } from "./analytics-atoms"
import "./analytics.css"


const STRIP_DAYS = 14

/**
 * «Аналитика» — one day at a time on the same editorial sheet as Today:
 * the date as the masthead, a two-week strip to jump around, then the
 * indices (only those the model could judge), the summary and what to do
 * next. A day that is not analysed yet is generated on request; a failure
 * says why and offers «Повторить».
 */
export function DayAnalyticsView() {
  const t = useT()
  const locale = useIntlLocale()
  const now = useMemo(() => new Date(), [])
  const today = localYmd(now)
  const [picked, setPicked] = useAtom(analyticsDateAtom)
  const date = picked && picked <= today ? picked : yesterdayYmd(now)
  const setDate = (d: string) => setPicked(d > today ? today : d)

  const query = useDayAnalytics(date)
  const dates = useAnalyticsDates()
  const { generate, regenerate } = useAnalyticsActions()
  const [failure, setFailure] = useState<{ date: string; error: string } | null>(null)

  const busy = (generate.isPending && generate.variables?.date === date) || (regenerate.isPending && regenerate.variables?.date === date)
  const run = (force: boolean) => {
    setFailure(null)
    const m = force ? regenerate : generate
    m.mutate(
      { date },
      {
        onSuccess: (result) => {
          const r = result as DayAnalyticsResult
          if (r.status === "error") setFailure({ date, error: r.error })
        },
        onError: (err) => setFailure({ date, error: t("finance.analytics.view.unavailable", { message: err.message }) }),
      },
    )
  }

  // ← / → walk the days (not while typing anywhere).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest("input, textarea, [contenteditable=true]") || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === "ArrowLeft") setDate(shiftYmd(date, -1))
      if (e.key === "ArrowRight" && date < today) setDate(shiftYmd(date, 1))
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  })

  const have = useMemo(() => new Set(dates.data ?? []), [dates.data])
  const result = query.data
  const error = failure?.date === date ? failure.error : null

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <DashboardHeader title={t("finance.analytics.view.title")} />
      <div className="an-page flex-1 overflow-y-auto">
        <div className="an-sheet">
          <header className="an-masthead">
            <div className="an-titlerow">
              <div className="min-w-0">
                <h1 className="an-title">{dayTitle(date, now)}</h1>
              </div>
              <div className="an-nav">
                <button type="button" className="an-navbtn" onClick={() => setDate(shiftYmd(date, -1))} aria-label={t("finance.analytics.view.prevDay")} title={t("finance.analytics.view.prevDayHint")}>
                  <ChevronLeft />
                </button>
                <button type="button" className="an-navbtn" disabled={date >= today} onClick={() => setDate(shiftYmd(date, 1))} aria-label={t("finance.analytics.view.nextDay")} title={t("finance.analytics.view.nextDayHint")}>
                  <ChevronRight />
                </button>
              </div>
            </div>
            <ol className="an-strip" aria-label={t("finance.analytics.view.lastTwoWeeks")}>
              {stripDays(today, STRIP_DAYS).map((d) => {
                const day = new Date(`${d}T12:00:00`)
                return (
                  <li key={d}>
                    <button
                      type="button"
                      className={cn("an-day", d === date && "an-day--current", have.has(d) && "an-day--has")}
                      aria-current={d === date ? "date" : undefined}
                      aria-label={`${dayTitle(d, now)}${have.has(d) ? t("finance.analytics.view.hasAnalysis") : ""}`}
                      onClick={() => setDate(d)}
                    >
                      <span className="an-day-wd">{day.toLocaleDateString(locale, { weekday: "short" }).replace(".", "")}</span>
                      <span className="an-day-n">{day.getDate()}</span>
                    </button>
                  </li>
                )
              })}
            </ol>
          </header>

          {query.isLoading ? (
            <div className="an-body" aria-busy="true">
              <div className="an-skeleton an-skeleton--row" />
              <div className="an-skeleton an-skeleton--text" />
            </div>
          ) : query.isError ? (
            <p className="an-state">{t("finance.analytics.view.loadFailed", { message: query.error?.message })}</p>
          ) : result?.status === "ready" ? (
            <DayReport analytics={result.analytics} busy={busy} error={error} onRegenerate={() => run(true)} />
          ) : result?.status === "empty" ? (
            <p className="an-state">{t("finance.analytics.view.emptyDay")}</p>
          ) : (
            <div className="an-body">
              <p className="an-state">
                {busy
                  ? t("finance.analytics.view.building")
                  : error ?? (date === today ? t("finance.analytics.view.dayInProgress") : t("finance.analytics.view.notBuilt"))}
              </p>
              <button type="button" className="an-action" disabled={busy} onClick={() => run(false)}>
                {busy ? t("finance.analytics.view.buildingShort") : error ? t("common.retry") : t("finance.analytics.view.build")}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function DayReport({ analytics, busy, error, onRegenerate }: { analytics: DayAnalytics; busy: boolean; error: string | null; onRegenerate: () => void }) {
  const t = useT()
  const cells = indexCells(analytics.indices)
  return (
    <div className="an-body">
      {cells.length ? (
        <dl className="an-indices">
          {cells.map((c) => (
            <div key={c.key} className="an-index">
              <dt className="an-index-label">{c.label}</dt>
              <dd className="an-index-value">
                {c.value}
                <span className="an-index-of">/10</span>
              </dd>
              <span className="an-index-line" aria-hidden="true">
                <span style={{ transform: `scaleX(${c.fraction})` }} />
              </span>
            </div>
          ))}
        </dl>
      ) : null}

      <p className="an-summary">{analytics.summary}</p>

      {analytics.recommendations.length ? (
        <section className="an-recs">
          <h2 className="an-runhead">{t("finance.analytics.view.whatToDo")}</h2>
          <ol className="an-reclist">
            {analytics.recommendations.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ol>
        </section>
      ) : null}

      <footer className="an-footer">
        <button type="button" className="an-link" disabled={busy} onClick={onRegenerate}>
          {busy ? t("finance.analytics.view.rebuilding") : t("finance.analytics.view.rebuild")}
        </button>
      </footer>
      {error ? <p className="an-state an-state--error">{error}</p> : null}
    </div>
  )
}
