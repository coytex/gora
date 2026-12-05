"use client"

/**
 * The icon rails of the dock: a group folded to a 36 px strip at the left or right edge of the dock. One icon per tab,
 * a hairline between folded groups, the quiet blue dot for news and a small count. A click peeks the tab over the chat
 * (`dock-peek.tsx`); the arrow keys move between the icons and Enter or Space peeks, like any button.
 */
import { useCallback, useRef } from "react"
import { PanelLeftOpen, PanelRightOpen } from "../../icons/gora"
import { Kbd } from "../../components/ui/kbd"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/ui/tooltip"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import type { RailSide } from "./dock-layout-v2"
import type { TabId } from "./dock-model"
import type { DockTabItem } from "./dock-tab-strip"

export const DOCK_RAIL_WIDTH = 36

export interface DockRailGroup {
  /** Index of the entry in the layout's `rails`, what `onPin` gives back */
  index: number
  tabs: DockTabItem[]
}

export interface DockRailProps {
  side: RailSide
  groups: DockRailGroup[]
  /** The tab that is peeked right now */
  peekTab: TabId | null
  onPeek: (tab: TabId, trigger: HTMLElement) => void
  onPin: (index: number) => void
}

function countLabel(count: DockTabItem["count"]): string | null {
  if (count === undefined || count === "" || count === 0) return null
  return typeof count === "number" && count > 99 ? "99+" : String(count)
}

export function DockRail({ side, groups, peekTab, onPeek, onPin }: DockRailProps) {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)

  const onKeyDown = useCallback((event: React.KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return
    const buttons = Array.from(ref.current?.querySelectorAll<HTMLElement>("button") ?? [])
    if (buttons.length === 0) return
    const at = buttons.indexOf(document.activeElement as HTMLElement)
    let next = at
    if (event.key === "ArrowDown") next = at < 0 ? 0 : (at + 1) % buttons.length
    else if (event.key === "ArrowUp") next = at < 0 ? buttons.length - 1 : (at - 1 + buttons.length) % buttons.length
    else next = event.key === "Home" ? 0 : buttons.length - 1
    event.preventDefault()
    buttons[next]?.focus()
  }, [])

  if (groups.length === 0) return null
  return (
    <div
      ref={ref}
      role="toolbar"
      aria-orientation="vertical"
      aria-label={t("macDock.dock.rail.label")}
      data-dock-rail={side}
      onKeyDown={onKeyDown}
      className={cn(
        "flex h-full flex-shrink-0 flex-col items-center gap-0.5 overflow-y-auto py-1.5",
        side === "left" ? "border-r border-hairline" : "border-l border-hairline",
      )}
      style={{ width: DOCK_RAIL_WIDTH }}
    >
      {groups.map((group, gi) => (
        <div key={group.index} className={cn("flex w-full flex-col items-center gap-0.5", gi > 0 && "mt-1 border-t border-hairline pt-1")}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                data-dock-rail-pin={group.index}
                aria-label={t("macDock.dock.rail.unfold")}
                onClick={() => onPin(group.index)}
                className="flex size-8 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {side === "left" ? <PanelLeftOpen className="size-4" /> : <PanelRightOpen className="size-4" />}
              </button>
            </TooltipTrigger>
            <TooltipContent side={side === "left" ? "right" : "left"}>{t("macDock.dock.rail.unfold")}</TooltipContent>
          </Tooltip>
          {group.tabs.map((item) => {
            const Icon = item.icon
            const open = peekTab === item.id
            const count = countLabel(item.count)
            return (
              <Tooltip key={item.id}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    data-dock-rail-tab={item.id}
                    data-active={open || undefined}
                    aria-label={item.title ?? item.label}
                    aria-pressed={open}
                    onClick={(event) => onPeek(item.id as TabId, event.currentTarget)}
                    className={cn(
                      "relative flex size-8 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                      open && "bg-foreground/[0.06] text-foreground",
                    )}
                  >
                    {Icon ? <Icon className="size-4" /> : <span className="text-meta">{item.label.slice(0, 1)}</span>}
                    {item.dot && (
                      <span aria-label={t("macDock.dock.hasNew")} className="absolute right-1 top-1 size-1.5 rounded-full bg-primary" />
                    )}
                    {count && <span className="absolute -bottom-0.5 right-0 text-meta tabular-nums text-muted-foreground">{count}</span>}
                  </button>
                </TooltipTrigger>
                <TooltipContent side={side === "left" ? "right" : "left"}>
                  {item.title ?? item.label}
                  {item.hotkey && <Kbd>{item.hotkey}</Kbd>}
                </TooltipContent>
              </Tooltip>
            )
          })}
        </div>
      ))}
    </div>
  )
}
