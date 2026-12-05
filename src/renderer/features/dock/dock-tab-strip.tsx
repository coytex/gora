"use client"

import type { ComponentType } from "react"
import { Maximize2, Minimize2, X } from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { Kbd } from "../../components/ui/kbd"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/ui/tooltip"
import { useT } from "../../lib/i18n"

/** A tab of the fixed catalog, as the strip draws it. Which tabs apply is decided upstream */
export interface DockTabItem {
  id: string
  label: string
  /** The full name for tooltips and menus when the label is short («Задачи» is «Фоновые задачи»); default: the label */
  title?: string
  /** One line about what the tab is, shown in the «+» menu */
  description?: string
  /** A quiet count after the label, "Изменения 7". Zero or undefined shows nothing */
  count?: number | string
  /** The blue dot: something new since this tab was last on screen */
  dot?: boolean
  /** The shortcut shown in the tooltip */
  hotkey?: string
  /** Drawn in front of the label in the compact mode of a group, and on rails and in menus */
  icon?: ComponentType<{ className?: string }>
}

const iconButtonClass =
  "size-7 flex-shrink-0 rounded-sm p-0 text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground"

export interface DockHeaderActionsProps {
  maximized: boolean
  onToggleMaximize: () => void
  /** ✕ hides the whole dock */
  onClose: () => void
  maximizeHotkey?: string
  closeHotkey?: string
}

/** ⤢ «Развернуть» and ✕ «Скрыть»: the pair in the header of the dock */
export function DockHeaderActions({
  maximized,
  onToggleMaximize,
  onClose,
  maximizeHotkey,
  closeHotkey,
}: DockHeaderActionsProps) {
  const t = useT()
  const maximizeLabel = maximized ? t("macDock.dock.restore") : t("macDock.dock.expand")
  return (
    <div className="flex flex-shrink-0 items-center gap-1">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            onClick={onToggleMaximize}
            aria-label={maximizeLabel}
            aria-pressed={maximized}
            className={iconButtonClass}
          >
            {maximized ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {maximizeLabel}
          {maximizeHotkey && <Kbd>{maximizeHotkey}</Kbd>}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label={t("macDock.dock.hide")} className={iconButtonClass}>
            <X className="size-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {t("macDock.dock.hide")}
          {closeHotkey && <Kbd>{closeHotkey}</Kbd>}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
