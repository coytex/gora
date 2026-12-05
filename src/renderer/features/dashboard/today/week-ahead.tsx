"use client"

import { Fragment } from "react"
import { useT } from "../../../lib/i18n"
import { TodaySection } from "./section"
import { groupWeekAhead, type WeekAheadItem } from "./today-helpers"

const KIND_LABEL: Record<WeekAheadItem["kind"], string | null> = {
  reminder: "hub.weekAhead.reminder",
  event: null,
  task: "hub.weekAhead.task",
  payment: "hub.weekAhead.payment",
}

/** The next seven days as a date-grouped, time-ruled list. Hidden when empty. */
export function WeekAhead({ items, now, onOpenCalendar }: { items: WeekAheadItem[]; now: Date; onOpenCalendar: () => void }) {
  const t = useT()
  const groups = groupWeekAhead(items, now.getTime())
  if (groups.length === 0) return null
  return (
    <TodaySection title={t("hub.weekAhead.title")} onOpen={onOpenCalendar}>
      <ul className="today-rows">
        {groups.map((group) => (
          <Fragment key={group.key}>
            <li className="today-dayhead">{group.label}</li>
            {group.items.map((item) => (
              <li key={`${item.kind}:${item.id}`} className="today-row">
                <span className="today-row-time">{item.time}</span>
                <span className="today-row-title">
                  {item.title}
                  {KIND_LABEL[item.kind] ? <span className="today-row-kind">{t(KIND_LABEL[item.kind]!)}</span> : null}
                </span>
                {item.money ? <span className="today-row-amount">{item.money}</span> : <span />}
              </li>
            ))}
          </Fragment>
        ))}
      </ul>
    </TodaySection>
  )
}
