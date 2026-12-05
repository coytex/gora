"use client"

import type { PointerEvent as ReactPointerEvent, ReactNode } from "react"
import { GripVertical, MoreHorizontal } from "../../../icons/gora"
import { useT } from "../../../lib/i18n"
import { cn } from "../../../lib/utils"
import { DropdownMenu, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu"
import { GoalDropdownContent, goalActions } from "../goals/goal-menu"
import type { GoalSummary } from "../goals/goal-types"
import type { GoalMutations } from "../goals/use-goal-mutations"
import { deadlineNote } from "../today/today-helpers"
import { goalPercent } from "./growth-helpers"
import type { GrowthGoal } from "./growth-types"

type Props = {
  goal: GrowthGoal
  gm: GoalMutations
  dragging: boolean
  /** This group is the current drop zone of a habit drag. */
  target: boolean
  onOpen: (goalId: string) => void
  onEdit: (goal: GoalSummary) => void
  onGrip: (e: ReactPointerEvent<HTMLElement>) => void
  /** The habit rows (with any drop line) and the «+ habit» row. */
  children: ReactNode
}

/**
 * A goal as the top level: a serif title (click → the detail pane), «42%»
 * with a thin line only once it moved, the next step, then its habit rows —
 * the title on the habit names' left edge. No card, no badge, no bar at zero.
 */
export function GoalGroup({ goal, gm, dragging, target, onOpen, onEdit, onGrip, children }: Props) {
  const t = useT()
  const pct = goalPercent(goal.progress)
  const fraction = goal.progress != null ? Math.max(0, Math.min(1, goal.progress / 100)) : 0
  const note = goal.status === "active" ? deadlineNote(goal.daysLeft) : null
  const actions = goalActions(goal, gm, onEdit, t)

  return (
    <section
      className={cn(
        "growth-group",
        goal.status === "done" && "growth-group--done",
        goal.status === "paused" && "growth-group--paused",
        dragging && "growth-group--dragging",
        target && "growth-group--target",
      )}
      data-growth-goal={goal.id}
      data-growth-group={goal.id}
      aria-label={goal.title}
    >
      <header className="growth-goalhead">
        <button type="button" className="growth-grip" aria-label={t("goals.goalGroup.dragLabel", { title: goal.title })} title={t("goals.habitRow.dragTitle")} onPointerDown={onGrip}>
          <GripVertical />
        </button>
        <h2 className="m-0 min-w-0">
          <button type="button" className="growth-goal-title" onClick={() => onOpen(goal.id)} title={t("goals.goalGroup.open")}>
            {goal.title}
          </button>
        </h2>
        {pct ? (
          <span className="growth-goal-pct" title={goal.status === "done" ? t("goals.helpers.status.done") : undefined}>
            {pct}
            <span className="growth-line" aria-hidden="true">
              <span style={{ transform: `scaleX(${fraction})` }} />
            </span>
          </span>
        ) : (
          <span />
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="growth-more" aria-label={t("goals.growth.actionsFor", { name: goal.title })}>
              <MoreHorizontal />
            </button>
          </DropdownMenuTrigger>
          <GoalDropdownContent actions={actions} />
        </DropdownMenu>
        {goal.status === "active" || goal.nextStep || note ? (
          <div className="growth-goal-sub">
            {goal.nextStep ? (
              <p className="growth-goal-step">{goal.nextStep}</p>
            ) : goal.status === "active" ? (
              <button type="button" className="growth-link growth-link--ghost growth-quiet" onClick={() => onOpen(goal.id)}>
                {t("goals.goalGroup.addStep")}
              </button>
            ) : null}
            {note ? <span className="growth-goal-note">{note.text}</span> : null}
          </div>
        ) : null}
      </header>
      {children}
    </section>
  )
}
