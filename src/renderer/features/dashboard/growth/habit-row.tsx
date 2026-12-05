"use client"

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import { Archive, ArrowDown, ArrowUp, Check, Flag, GripVertical, MoreHorizontal, Pause, Pencil, Play, Plus, Trash2, X } from "../../../icons/gora"
import { useT } from "../../../lib/i18n"
import { cn } from "../../../lib/utils"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../../../components/ui/dropdown-menu"
import { monthStrip, stripCellTitle, stripWeeks } from "../today/today-helpers"
import { candidateDetail, habitMonth, scheduleText, streakTitle, type LinkCandidate } from "./growth-helpers"
import { LOOSE, type GrowthHabit } from "./growth-types"

export type GoalOption = { id: string; title: string; emoji: string | null }

type Props = {
  habit: GrowthHabit
  /** The goal this row sits under; null for the loose-habits block. */
  goalId: string | null
  goals: GoalOption[]
  now: Date
  canUp: boolean
  canDown: boolean
  dragging: boolean
  onToggle: () => void
  onEdit: () => void
  onMove: (goalId: string | null) => void
  onNudge: (delta: -1 | 1) => void
  onPause: (paused: boolean) => void
  onArchive: () => void
  onDelete: () => void
  onGrip: (e: ReactPointerEvent<HTMLElement>) => void
}

/**
 * One habit: the big check on the left, the name (click → the edit sheet),
 * the streak, five weeks of filled cells, a muted schedule, and ⋯ on hover.
 * Settings never sit in the row — they live in the sheet.
 */
export function HabitRow({ habit, goalId, goals, now, canUp, canDown, dragging, onToggle, onEdit, onMove, onNudge, onPause, onArchive, onDelete, onGrip }: Props) {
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
  const sched = scheduleText(habit.scheduleDays, habit.reminderTime, t)
  const month = habitMonth(habit)
  const cells = monthStrip(month, now)
  const doneDays = month.filter(Boolean).length
  const streak = streakTitle(habit.streak, t)
  const otherGoals = goals.filter((g) => g.id !== goalId)

  return (
    <li
      className={cn("growth-row", habit.doneToday && "growth-row--done", habit.paused && "growth-row--paused", dragging && "growth-row--dragging")}
      data-growth-habit={habit.id}
    >
      <button type="button" className="growth-grip" aria-label={t("goals.habitRow.dragLabel", { name: habit.name })} title={t("goals.habitRow.dragTitle")} onPointerDown={onGrip}>
        <GripVertical />
      </button>

      <button
        type="button"
        className={cn("growth-check", habit.doneToday && "growth-check--done", off && "growth-check--off", justDone && "growth-check--just-done")}
        aria-label={habit.doneToday ? t("goals.habitRow.uncheck", { name: habit.name }) : t("goals.habitRow.check", { name: habit.name })}
        aria-pressed={habit.doneToday}
        title={off ? t("goals.habitRow.offSchedule") : undefined}
        onClick={onToggle}
      >
        {habit.doneToday ? <Check strokeWidth={2.5} /> : null}
      </button>

      <span className="growth-namecell">
        <button type="button" className="growth-name" onClick={onEdit} title={t("goals.habitRow.edit")}>
          {habit.name}
        </button>
        {habit.streak > 0 ? (
          <span className="growth-streak" title={streak ?? undefined}>
            {habit.streak}
          </span>
        ) : null}
      </span>

      <span className="growth-strip" role="img" aria-label={doneDays > 0 ? t("goals.habitRow.strip.some", { name: habit.name, done: doneDays, total: month.length }) : t("goals.habitRow.strip.none", { name: habit.name })}>
        {stripWeeks(cells).map((week, w) => (
          <span key={w} className="growth-week">
            {week.map((cell, i) => (
              <span
                key={i}
                title={stripCellTitle(cell)}
                className={cn("growth-cell", cell.done && "growth-cell--done", cell.today && "growth-cell--today")}
              />
            ))}
          </span>
        ))}
      </span>

      {sched ? <span className="growth-sched">{sched}</span> : null}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className="growth-more" aria-label={t("goals.growth.actionsFor", { name: habit.name })}>
            <MoreHorizontal />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[220px]">
          <DropdownMenuItem onSelect={onEdit}>
            <Pencil className="mr-2 size-4" /> {t("goals.habitRow.edit")}
          </DropdownMenuItem>
          {/* The phone's wording: «Link to goal…» for a loose habit, «Move to another goal…» + «Unlink from goal» for a linked one. */}
          {otherGoals.length ? (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Flag className="mr-2 size-4" /> {goalId ? t("goals.habitRow.moveGoal") : t("goals.habitRow.linkGoal")}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="min-w-[220px] max-h-[320px] overflow-y-auto">
                {otherGoals.map((g) => (
                  <DropdownMenuItem key={g.id} onSelect={() => onMove(g.id)}>
                    {g.title}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ) : null}
          {goalId ? (
            <DropdownMenuItem onSelect={() => onMove(null)}>
              <X className="mr-2 size-4" /> {t("goals.habitRow.unlink")}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!canUp} onSelect={() => onNudge(-1)}>
            <ArrowUp className="mr-2 size-4" /> {t("goals.habitRow.up")}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!canDown} onSelect={() => onNudge(1)}>
            <ArrowDown className="mr-2 size-4" /> {t("goals.habitRow.down")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {habit.paused ? (
            <DropdownMenuItem onSelect={() => onPause(false)}>
              <Play className="mr-2 size-4" /> {t("goals.menu.resume")}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem onSelect={() => onPause(true)}>
              <Pause className="mr-2 size-4" /> {t("goals.menu.pause")}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={onArchive}>
            <Archive className="mr-2 size-4" /> {t("goals.habitRow.archive")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onDelete} className="text-destructive focus:text-destructive [&_svg]:text-destructive">
            <Trash2 className="mr-2 size-4" /> {t("common.delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  )
}

/**
 * The «+ habit» line under a group: a ghost link that becomes a bare input.
 * Under a goal with existing habits to offer it opens a picker first:
 * «New habit», then «Or link an existing one» (unlinked first).
 */
export function AddHabitRow({ quiet, creating, onCreate, candidates, onLink }: {
  /** Shown only while the pointer or focus is in the group (the goal blocks stay calm). */
  quiet?: boolean
  creating: boolean
  onCreate: (name: string) => Promise<void>
  candidates?: LinkCandidate[]
  onLink?: (candidate: LinkCandidate) => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const typing = useRef(false)
  const submit = async () => {
    const text = name.trim()
    if (!text || creating) return
    await onCreate(text)
    setName("")
  }
  const ghost = (
    <button type="button" className={cn("growth-link growth-link--ghost", quiet && "growth-quiet")} onClick={candidates?.length && onLink ? undefined : () => setOpen(true)}>
      {t("goals.habitRow.addHabit")}
    </button>
  )
  return (
    <div className="growth-addrow">
      {open ? (
        <div className="growth-inline">
          <input
            autoFocus
            className="growth-inline-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); void submit() }
              if (e.key === "Escape") { setName(""); setOpen(false) }
            }}
            onBlur={() => { if (!name.trim()) setOpen(false) }}
            placeholder={t("goals.habitRow.namePlaceholder")}
            maxLength={200}
            aria-label={t("goals.habitRow.newHabit")}
            disabled={creating}
          />
          <span className="growth-inline-hint">{creating ? t("goals.habitRow.adding") : t("goals.habitRow.addHint")}</span>
        </div>
      ) : candidates?.length && onLink ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>{ghost}</DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="min-w-[260px] max-w-[360px]"
            onCloseAutoFocus={(e) => {
              // Keep focus for the input that «New habit» just opened.
              if (typing.current) { e.preventDefault(); typing.current = false }
            }}
          >
            <DropdownMenuItem onSelect={() => { typing.current = true; setOpen(true) }}>
              <Plus className="mr-2 size-4" /> {t("goals.habitRow.newHabit")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>{t("goals.habitRow.linkExisting")}</DropdownMenuLabel>
            <div className="max-h-[280px] overflow-y-auto">
              {candidates.map((c) => (
                <DropdownMenuItem key={c.habit.id} onSelect={() => onLink(c)} className="flex-col items-start gap-0">
                  <span className="max-w-full truncate">{c.habit.name}</span>
                  <span className="max-w-full truncate text-meta text-muted-foreground">{candidateDetail(c, t)}</span>
                </DropdownMenuItem>
              ))}
            </div>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        ghost
      )}
    </div>
  )
}
