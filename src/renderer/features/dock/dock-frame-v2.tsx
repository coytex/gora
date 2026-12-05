"use client"

import { useRef, useState } from "react"
import { PaneSplitter } from "../../components/ui/pane-splitter"
import { useT } from "../../lib/i18n"
import { cn } from "../../lib/utils"
import type { ChatSide } from "./dock-layout-v2"

export const DOCK_FRAME_MIN_WIDTH = 320

export interface DockFrameV2Props {
  /** The dock is open. Closed, it stays mounted: out of the layout flow, invisible, at its last width */
  open: boolean
  /** The width to draw (saved width clamped to the budget); never written back from here */
  width: number
  minWidth: number
  maxWidth: number
  onResize: (width: number) => void
  onResetWidth: () => void
  maximized: boolean
  /** Level C, the chat side is on screen: invisible, keeps its size */
  suspended?: boolean
  /** The side the chat is on: the dock is on the other one, its width handle on the edge toward the chat */
  chatSide: ChatSide
  children: React.ReactNode
  className?: string
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

/**
 * The frame of the free layout: the column that holds the engine, on the right of the chat or on its left. Open and closed stay mounted, width drag with the handle on the chat's edge, maximized,
 * suspended in level C), but with an engine inside instead of a fixed upper half and sections.
 */
export function DockFrameV2({
  open,
  width,
  minWidth,
  maxWidth,
  onResize,
  onResetWidth,
  maximized,
  suspended = false,
  chatSide,
  children,
  className,
}: DockFrameV2Props) {
  const t = useT()
  const [liveWidth, setLiveWidth] = useState<number | null>(null)
  const dragStartWidth = useRef(width)
  const drawWidth = liveWidth ?? width
  // Chat on the left: the dock is on the right and its handle on its left edge, dragging it left widens it
  const sign = chatSide === "left" ? -1 : 1

  const handle = !maximized && (
    <PaneSplitter
      orientation="vertical"
      // Above the tab bodies, which are laid over their slots in a z-30 layer and would take the panel half of the grab zone
      className="z-40"
      label={t("macDock.dock.rightWidth")}
      onDragStart={() => {
        dragStartWidth.current = width
      }}
      onDrag={(delta) => setLiveWidth(clamp(dragStartWidth.current + sign * delta, minWidth, maxWidth))}
      onDragEnd={(delta) => {
        onResize(clamp(dragStartWidth.current + sign * delta, minWidth, maxWidth))
        setLiveWidth(null)
      }}
      onDoubleClick={onResetWidth}
    />
  )

  return (
    <aside
      aria-label={t("macDock.dock.rightPanel")}
      data-right-dock=""
      data-dock-frame="v2"
      data-open={open}
      data-maximized={maximized || undefined}
      data-hidden={!open || suspended || undefined}
      inert={!open || suspended}
      className={cn(
        "flex h-full min-w-0 bg-tl-background",
        maximized ? "min-w-0 flex-1" : "flex-shrink-0",
        // Closed: out of the flow, invisible, at its last width. The parent is `relative`
        !open && "pointer-events-none invisible absolute top-0",
        !open && (chatSide === "left" ? "right-0" : "left-0"),
        open && suspended && "invisible",
        className,
      )}
      style={maximized ? undefined : { width: drawWidth }}
    >
      {chatSide === "left" && handle}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      {chatSide === "right" && handle}
    </aside>
  )
}
