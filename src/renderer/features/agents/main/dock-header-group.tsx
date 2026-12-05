"use client"

import { useT, translate } from "../../../lib/i18n"
import { PanelRight } from "../../../icons/gora"
import { Button } from "../../../components/ui/button"
import { Kbd } from "../../../components/ui/kbd"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../../components/ui/tooltip"
import { cn } from "../../../lib/utils"
import type { NarrowSide } from "../../dock/dock-model"
import { BackgroundTasksPill, needsAttentionPill } from "../../background-tasks/background-tasks-pill"
import type { BackgroundCounts } from "../../background-tasks/model"

/** One quiet icon action in the header: muted, a soft fill on hover, the same fill while pressed. */
const HEADER_ICON_BUTTON =
  "h-7 w-7 shrink-0 rounded-md p-0 text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
const HEADER_PRESSED = "bg-foreground/[0.06] text-foreground"

export interface DockHeaderGroupProps {
  /** The chat's background work; the indicator is hidden while nothing calls for a look */
  tasks: BackgroundCounts | null
  /** «Фоновые задачи» is on screen: the indicator is pressed */
  tasksOpen: boolean
  /** The right dock is on screen */
  rightOpen: boolean
  /** Something new in a section of the hidden dock (terminal output, a new task): a dot on «Правая панель» */
  rightAttention?: boolean
  onToggleTasks: () => void
  onToggleRight: () => void
  hotkeys?: { tasks?: string; right?: string }
}

/** «2 фоновые», «1 фоновая», «5 фоновых» */
export function runningTasksLabel(n: number): string {
  return translate("chat.dock.running", { count: n })
}

/**
 * Rule 13: the group on the right of the header reads [indicator] | [Правая панель]. While the right dock is shut
 * there is ONE indicator for what happens in it (background work: a question, a failure, what runs), and the panel
 * toggle is pressed while the dock is on screen. With the dock open the counters live on its tabs («Изменения 1»,
 * «Задачи 1»), so the header repeats none of them: no second pill, no «+120 −34».
 */
export function DockHeaderGroup({
  tasks,
  tasksOpen,
  rightOpen,
  rightAttention = false,
  onToggleTasks,
  onToggleRight,
  hotkeys,
}: DockHeaderGroupProps) {
  const t = useT()
  const hasPill = !rightOpen && !!tasks && needsAttentionPill(tasks)
  // One indicator: the dot on the toggle waits while the pill already says something is going on
  const showDot = rightAttention && !rightOpen && !hasPill
  return (
    <div data-dock-header-group="" className="flex shrink-0 items-center gap-1">
      {hasPill && <BackgroundTasksPill compact counts={tasks} open={tasksOpen} onToggle={onToggleTasks} hotkey={hotkeys?.tasks} />}
      {hasPill && <span aria-hidden data-header-divider="" className="mx-1 h-4 w-px shrink-0 bg-hairline" />}
      <Tooltip delayDuration={500}>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            onClick={onToggleRight}
            aria-label={showDot ? t("chat.dock.rightPanelNew") : t("chat.dock.rightPanel")}
            aria-pressed={rightOpen}
            className={cn(HEADER_ICON_BUTTON, "relative", rightOpen && HEADER_PRESSED)}
          >
            <PanelRight className="h-4 w-4" />
            {showDot && (
              <span aria-hidden data-attention-dot="" className="absolute right-1 top-1 size-1.5 rounded-full bg-primary" />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {t("chat.dock.rightPanel")}
          {hotkeys?.right && <Kbd>{hotkeys.right}</Kbd>}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}

/** Level C (section 5): chat and dock take the row in turn, this switch picks the side. */
export function NarrowSideSwitch({ side, onSide }: { side: NarrowSide; onSide: (side: NarrowSide) => void }) {
  const t = useT()
  const items: Array<{ id: NarrowSide; label: string }> = [
    { id: "chat", label: t("chat.dock.sideChat") },
    { id: "dock", label: t("chat.dock.sideDock") },
  ]
  return (
    <div role="radiogroup" aria-label={t("chat.dock.whatToShow")} className="flex h-7 shrink-0 items-center rounded-md border border-hairline p-0.5">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="radio"
          aria-checked={side === item.id}
          onClick={() => onSide(item.id)}
          className={cn(
            "h-full rounded-sm px-2 text-meta transition-colors",
            side === item.id ? "bg-foreground/[0.06] text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}
