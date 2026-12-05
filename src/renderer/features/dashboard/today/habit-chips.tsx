"use client"

import { useEffect, useRef, useState } from "react"
import { Check } from "../../../icons/gora"
import { cn } from "../../../lib/utils"
import { useT } from "../../../lib/i18n"
import { TodaySection } from "./section"
import type { TodayHabit } from "./today-types"

type Props = {
  habits: TodayHabit[]
  loading: boolean
  onToggle: (habitId: string) => void
  onOpenHabits: () => void
}

/**
 * Habits as large tappable chips. Due ones first; the ones not scheduled for
 * today sit at the end with a dashed edge and can still be ticked. The history
 * lives in «Рост».
 */
export function HabitChips({ habits, loading, onToggle, onOpenHabits }: Props) {
  const t = useT()
  if (!loading && habits.length === 0) return null
  const ordered = [...habits].sort((a, b) => Number(b.dueToday) - Number(a.dueToday))
  return (
    <TodaySection title={t("hub.habits.title")} onOpen={onOpenHabits}>
      {loading && habits.length === 0 ? (
        <div className="today-chips">
          <div className="today-skeleton today-skeleton--chip" />
          <div className="today-skeleton today-skeleton--chip" />
        </div>
      ) : (
        <div className="today-chips" role="group" aria-label={t("hub.habits.todayGroup")}>
          {ordered.map((habit) => (
            <HabitChip key={habit.id} habit={habit} onToggle={() => onToggle(habit.id)} />
          ))}
        </div>
      )}
    </TodaySection>
  )
}

function HabitChip({ habit, onToggle }: { habit: TodayHabit; onToggle: () => void }) {
  const t = useT()
  const [justDone, setJustDone] = useState(false)
  const first = useRef(true)

  // The check draws itself only on a fresh tick, not on page load.
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    if (!habit.doneToday) return
    setJustDone(true)
    const id = setTimeout(() => setJustDone(false), 400)
    return () => clearTimeout(id)
  }, [habit.doneToday])

  const off = !habit.dueToday && !habit.doneToday
  const label = t(habit.doneToday ? "hub.habits.uncheck" : "hub.habits.check", { name: habit.name })
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={habit.doneToday}
      title={habit.streak > 0 ? t("hub.habits.streak", { count: habit.streak }) : undefined}
      onClick={onToggle}
      className={cn("today-chip", habit.doneToday && "today-chip--done", off && "today-chip--off", justDone && "today-chip--just-done")}
    >
      <span className="today-chip-mark" aria-hidden="true">
        {habit.doneToday ? <Check strokeWidth={2.5} /> : null}
      </span>
      <span className="today-chip-name">{habit.name}</span>
      {habit.streak > 0 ? <span className="today-chip-streak">{habit.streak}</span> : null}
    </button>
  )
}
