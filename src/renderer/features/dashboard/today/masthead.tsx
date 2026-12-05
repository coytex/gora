"use client"

import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { moodLine, type MoodInput } from "../../../../shared/today-mood"
import { useT } from "../../../lib/i18n"
import { formatDayTitle, placeLabel, weatherLabel } from "./today-helpers"
import { Skeleton } from "./section"
import type { TodayOverview } from "./today-types"

type Props = {
  now: Date
  overview: TodayOverview | undefined
  loading: boolean
  eventsLeft: number
  nextEventTime: string | null
}

/**
 * The masthead: the day itself as the serif title («Вторник, 3 ноября»), then
 * one meta row — weather and place — and one factual line (or nothing).
 */
export function Masthead({ now, overview, loading, eventsLeft, nextEventTime }: Props) {
  const reduced = useReducedMotion()
  const t = useT()
  const hour = now.getHours()

  const followUps = overview?.people.followUps ?? []
  const fact: string | null = overview
    ? moodLine({
        hour,
        isWeekend: overview.isWeekend,
        ring: overview.ring,
        eventsLeft,
        nextEventTime,
        followUps: followUps.length,
        followUpName: followUps[0]?.name ?? null,
        birthdayToday: overview.people.birthdays.find((b) => b.inDays === 0)?.name ?? null,
        topGoal: overview.goals[0]?.title ?? null,
        milestone: overview.milestone ? { name: overview.milestone.name, streak: overview.milestone.streak } : null,
      } satisfies MoodInput, t)
    : null

  return (
    <motion.header
      className="today-masthead"
      initial={reduced ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2, ease: [0.2, 0, 0, 1] }}
    >
      <h1 className="today-title">{formatDayTitle(now)}</h1>

      <div className="today-metarow">
        <div className="today-dateline">
          {overview?.weather ? <span title={overview.weather.place ?? undefined}>{weatherLabel(overview.weather)}</span> : null}
          {overview?.weather?.place ? <span>{placeLabel(overview.weather.place)}</span> : null}
        </div>
      </div>

      {loading && !overview ? (
        <Skeleton className="today-skeleton--fact" />
      ) : (
        <AnimatePresence mode="wait" initial={false}>
          {fact ? (
            <motion.p
              key={fact}
              className="today-fact"
              initial={reduced ? false : { opacity: 0, y: 3 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduced ? undefined : { opacity: 0 }}
              transition={{ duration: 0.2, ease: [0.2, 0, 0, 1] }}
            >
              {fact}
            </motion.p>
          ) : null}
        </AnimatePresence>
      )}
    </motion.header>
  )
}
