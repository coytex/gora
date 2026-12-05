"use client"

/**
 * The peek: a folded tab shown over the chat, next to the dock. It is only the frame (a header with the tab's name,
 * «Развернуть» and ✕, and an empty slot): the tab's own node is laid over the slot by the overlay system, so a preview
 * webview or a terminal behind a rail is the same instance it was in the group.
 *
 * Esc and a click outside close it (the engine and the row handle both); the panel takes the focus when it opens.
 */
import { useLayoutEffect, useRef } from "react"
import { PanelRightOpen, X } from "../../icons/gora"
import { Button } from "../../components/ui/button"
import { Kbd } from "../../components/ui/kbd"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/ui/tooltip"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import { DockOverlaySlot } from "./dock-portal-host"
import type { ChatSide } from "./dock-layout-v2"
import type { DockTabItem } from "./dock-tab-strip"

export const PEEK_MIN_WIDTH = 420
export const PEEK_MAX_WIDTH = 720

/** How wide the peek is: as wide as the dock, within 420 and 720 px, never more than 70% of the row. Pure. */
export function peekWidth(dockWidth: number, rowWidth: number): number {
  const wanted = Math.min(PEEK_MAX_WIDTH, Math.max(PEEK_MIN_WIDTH, dockWidth))
  return Math.max(240, Math.min(wanted, Math.round(rowWidth * 0.7)))
}

export interface DockPeekProps {
  item: DockTabItem
  /** Id of the tab's stable node (the slot lays it over the panel body) */
  portalId: string
  /** The chat's side: the peek grows out of the dock's edge that faces the chat */
  chatSide: ChatSide
  /** Distance of the dock's inner edge from the row edge on the dock's side */
  offset: number
  width: number
  onPin: () => void
  onClose: () => void
}

export function DockPeek({ item, portalId, chatSide, offset, width, onPin, onClose }: DockPeekProps) {
  const t = useT()
  const ref = useRef<HTMLElement>(null)
  // The chat is on the left, so the dock is on the right: the peek covers the chat from the dock's left edge
  const edge = chatSide === "left" ? { right: offset } : { left: offset }
  useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true })
  }, [item.id])

  return (
    <section
      ref={ref}
      tabIndex={-1}
      role="complementary"
      aria-label={item.title ?? item.label}
      data-dock-peek={item.id}
      className={cn(
        "pointer-events-auto absolute top-0 bottom-0 flex min-w-0 flex-col bg-tl-background shadow-float outline-none",
        chatSide === "left" ? "border-l border-hairline-strong" : "border-r border-hairline-strong",
      )}
      style={{ width, ...edge }}
    >
      <div className="flex h-10 flex-shrink-0 items-center gap-1.5 border-b border-hairline pl-3 pr-2">
        {item.icon && <item.icon className="size-4 flex-shrink-0 text-muted-foreground" />}
        <span className="min-w-0 flex-1 truncate text-caption text-foreground">{item.title ?? item.label}</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("macDock.dock.rail.unfold")}
              onClick={onPin}
              className="size-7 rounded-sm p-0 text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground"
            >
              <PanelRightOpen className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t("macDock.dock.rail.unfold")}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("macDock.dock.rail.closePeek")}
              onClick={onClose}
              className="size-7 rounded-sm p-0 text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground"
            >
              <X className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            {t("macDock.dock.rail.closePeek")}
            <Kbd>Esc</Kbd>
          </TooltipContent>
        </Tooltip>
      </div>
      <div className="relative min-h-0 flex-1">
        <DockOverlaySlot id={portalId} shown />
      </div>
    </section>
  )
}
