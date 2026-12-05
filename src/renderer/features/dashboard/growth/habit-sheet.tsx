"use client"

import { useState } from "react"
import { toast } from "sonner"
import { useT } from "../../../lib/i18n"
import { Button } from "../../../components/ui/button"
import { Input } from "../../../components/ui/input"
import { TimePicker } from "../../../components/ui/date-picker"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../components/ui/select"
import { weekdays } from "./growth-helpers"
import { LOOSE, type GrowthHabit } from "./growth-types"
import type { GoalOption } from "./habit-row"
import type { GrowthMutations } from "./use-growth"

type Props = {
  habit: GrowthHabit
  goalId: string | null
  goals: GoalOption[]
  m: GrowthMutations
  onClose: () => void
}

/** Seven round toggles Mon…Sun; at least one day stays on. */
export function DayToggles({ value, onChange }: { value: number[]; onChange: (days: number[]) => void }) {
  const t = useT()
  return (
    <div className="growth-days" role="group" aria-label={t("goals.habitSheet.daysLabel")}>
      {weekdays(t).map(({ day, label }) => {
        const on = value.includes(day)
        return (
          <button
            key={day}
            type="button"
            className="growth-day"
            aria-pressed={on}
            onClick={() => {
              const next = on ? value.filter((d) => d !== day) : [...value, day].sort((a, b) => a - b)
              if (!next.length) { toast(t("goals.habitSheet.oneDay"), { duration: 1600 }); return }
              onChange(next)
            }}
          >
            {label}
          </button>
        )
      })}
    </div>
  )
}

/**
 * The habit sheet: name, days, reminder, goal. Everything that used to sit
 * permanently in a card lives here and is opened from the row or its ⋯.
 */
export function HabitSheet({ habit, goalId, goals, m, onClose }: Props) {
  const t = useT()
  const [name, setName] = useState(habit.name)
  const [days, setDays] = useState<number[]>(habit.scheduleDays)
  const [reminder, setReminder] = useState<string | null>(habit.reminderTime)
  const [goal, setGoal] = useState<string>(goalId ?? LOOSE)
  const busy = m.update.isPending || m.linkHabit.isPending
  const canSave = name.trim().length > 0 && !busy

  const submit = () => {
    if (!canSave) return
    const nextGoal = goal === LOOSE ? null : goal
    const changedGoal = nextGoal !== goalId
    m.update.mutate(
      { id: habit.id, name: name.trim(), schedule: days, reminderTime: reminder },
      {
        onSuccess: () => {
          if (changedGoal) m.linkHabit.mutate({ habitId: habit.id, goalId: nextGoal }, { onSuccess: onClose })
          else onClose()
        },
      },
    )
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        className="w-[440px] gap-0 p-0"
        onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); submit() } }}
      >
        <DialogHeader className="px-6 pt-5 pb-3">
          <DialogTitle className="text-lead">{t("goals.habitSheet.title")}</DialogTitle>
          <DialogDescription className="text-meta">{t("goals.habitSheet.description")}</DialogDescription>
        </DialogHeader>
        <form className="px-6 pb-5" onSubmit={(e) => { e.preventDefault(); submit() }}>
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("goals.habitSheet.namePlaceholder")}
            maxLength={200}
            aria-label={t("goals.habitSheet.nameLabel")}
            className="h-10 text-body"
          />
          <div className="growth-field">
            <span className="growth-field-label">{t("goals.habitSheet.days")}</span>
            <DayToggles value={days} onChange={setDays} />
          </div>
          <div className="growth-field">
            <span className="growth-field-label">{t("goals.habitSheet.reminder")}</span>
            <TimePicker value={reminder} onChange={setReminder} clearable placeholder={t("goals.habitSheet.noReminder")} />
          </div>
          <div className="growth-field">
            <span className="growth-field-label">{t("goals.habitSheet.goal")}</span>
            <Select value={goal} onValueChange={setGoal}>
              <SelectTrigger aria-label={t("goals.habitSheet.goal")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {goals.map((g) => (
                  <SelectItem key={g.id} value={g.id}>
                    {g.title}
                  </SelectItem>
                ))}
                <SelectItem value={LOOSE}>{t("goals.growthView.looseHabits")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </form>
        <DialogFooter className="border-t border-hairline-strong px-6 py-3">
          <span className="mr-auto text-meta text-muted-foreground">{t("goals.habitSheet.saveHint")}</span>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="button" size="sm" disabled={!canSave} onClick={submit}>{busy ? t("goals.habitSheet.saving") : t("common.save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
