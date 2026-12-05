"use client"

import { Check } from "../../../icons/gora"
import { cn } from "../../../lib/utils"
import { useT } from "../../../lib/i18n"
import { TodaySection } from "./section"
import { eventIsPast, formatEventTime, toDate } from "./today-helpers"
import type { CalendarEntry } from "./today-types"

type Props = {
  entries: CalendarEntry[]
  loading: boolean
  now: Date
  eventsLeft: number
  busy: boolean
  onToggleTask: (id: string, completed: boolean) => void
  onOpenCalendar: () => void
}

/** Today's events and board tasks as a time-ruled list. Hidden when the day is empty. */
export function DayRows({ entries, loading, now, eventsLeft, busy, onToggleTask, onOpenCalendar }: Props) {
  const t = useT()
  if (loading || entries.length === 0) return null
  const events = entries.filter((e) => e.kind === "event").length
  const meta = events > 0 && eventsLeft > 0 && eventsLeft < events
    ? t("hub.dayRows.moreEvents", { count: eventsLeft })
    : null
  const sorted = [...entries].sort((a, b) => (toDate(a.startAt)?.getTime() ?? 0) - (toDate(b.startAt)?.getTime() ?? 0))

  return (
    <TodaySection title={t("hub.dayRows.title")} meta={meta} onOpen={onOpenCalendar}>
      <ul className="today-rows">
        {sorted.map((entry) => {
          const isTask = entry.kind === "boardTask"
          const done = isTask && entry.completed === 1
          const start = toDate(entry.startAt)
          const past = !isTask && eventIsPast(entry, now.getTime())
          const time = isTask ? (start ? formatEventTime(start, null, 0) : "") : start ? formatEventTime(start, entry.endAt, entry.allDay ?? 0) : ""
          return (
            <li key={`${entry.kind}:${entry.sourceId}`} className={cn("today-row", (past || done) && "today-row--past")}>
              <span className="today-row-time">{time}</span>
              <span className={cn("today-row-title", done && "today-row-title--done")}>
                {entry.title}
                {isTask ? <span className="today-row-kind">{t("hub.dayRows.fromBoard")}</span> : null}
              </span>
              {isTask ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onToggleTask(entry.sourceId, !done)}
                  aria-label={done ? t("hub.dayRows.reopenTask") : t("hub.dayRows.completeTask")}
                  className={cn("today-mark", done && "today-mark--done")}
                >
                  {done ? <Check strokeWidth={2.5} /> : null}
                </button>
              ) : (
                <span />
              )}
            </li>
          )
        })}
      </ul>
    </TodaySection>
  )
}
