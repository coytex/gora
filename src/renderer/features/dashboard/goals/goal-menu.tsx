"use client"

import type { ReactNode } from "react"
import { Check, Pause, Pencil, Play, RotateCcw, Trash2 } from "../../../icons/gora"
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "../../../components/ui/context-menu"
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "../../../components/ui/dropdown-menu"
import type { Translate } from "../../../../shared/i18n"
import { translate } from "../../../lib/i18n"
import type { GoalSummary } from "./goal-types"
import type { GoalMutations } from "./use-goal-mutations"

export type GoalAction = { key: string; label: string; icon: ReactNode; onSelect: () => void; danger?: boolean; separatorBefore?: boolean }

/** The same action list feeds the ⋯ dropdown and the right-click context menu. */
export function goalActions(goal: GoalSummary, m: GoalMutations, onEdit: (goal: GoalSummary) => void, t: Translate = translate): GoalAction[] {
  const isDone = goal.status === "done"
  const isPaused = goal.status === "paused"
  return [
    { key: "edit", label: t("common.edit"), icon: <Pencil />, onSelect: () => onEdit(goal) },
    isPaused
      ? { key: "resume", label: t("goals.menu.resume"), icon: <Play />, onSelect: () => m.setStatus(goal, "active") }
      : { key: "pause", label: t("goals.menu.pause"), icon: <Pause />, onSelect: () => m.setStatus(goal, "paused") },
    isDone
      ? { key: "reopen", label: t("goals.menu.reopen"), icon: <RotateCcw />, onSelect: () => m.setStatus(goal, "active") }
      : { key: "done", label: t("goals.menu.markDone"), icon: <Check />, onSelect: () => m.setStatus(goal, "done") },
    { key: "delete", label: t("common.delete"), icon: <Trash2 />, onSelect: () => void m.remove(goal), danger: true, separatorBefore: true },
  ]
}

const itemClass = (danger?: boolean) => (danger ? "text-destructive focus:text-destructive [&_svg]:text-destructive" : "")

export function GoalDropdownContent({ actions }: { actions: GoalAction[] }) {
  return (
    <DropdownMenuContent align="end" className="min-w-[200px]" onClick={(e) => e.stopPropagation()}>
      {actions.map((a) => (
        <div key={a.key}>
          {a.separatorBefore ? <DropdownMenuSeparator /> : null}
          <DropdownMenuItem onSelect={a.onSelect} className={itemClass(a.danger)}>
            <span className="mr-2 inline-flex [&_svg]:size-4">{a.icon}</span>
            {a.label}
          </DropdownMenuItem>
        </div>
      ))}
    </DropdownMenuContent>
  )
}

export function GoalContextContent({ actions }: { actions: GoalAction[] }) {
  return (
    <ContextMenuContent className="min-w-[200px]">
      {actions.map((a) => (
        <div key={a.key}>
          {a.separatorBefore ? <ContextMenuSeparator /> : null}
          <ContextMenuItem onSelect={a.onSelect} className={itemClass(a.danger)}>
            <span className="mr-2 inline-flex [&_svg]:size-4">{a.icon}</span>
            {a.label}
          </ContextMenuItem>
        </div>
      ))}
    </ContextMenuContent>
  )
}
