"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { cn } from "../../lib/utils"

/** A pointer has to travel this far before a press counts as a drag */
const DRAG_THRESHOLD = 3
const KEYBOARD_STEP = 16
const KEYBOARD_STEP_LARGE = 64

export interface PaneSplitterProps {
  /**
   * "vertical" is a vertical line between panes standing side by side (dragged along X).
   * "horizontal" is a horizontal line between stacked panes (dragged along Y).
   */
  orientation: "vertical" | "horizontal"
  /** A drag began: the owner takes a snapshot of the size it is about to change */
  onDragStart?: () => void
  /** Offset from the press in px along the axis, positive to the right or down */
  onDrag: (delta: number) => void
  /** A drag that actually moved ended. A press without movement never reports anything */
  onDragEnd?: (delta: number) => void
  /** A double click on the line: reset or toggle, the owner decides */
  onDoubleClick?: () => void
  /** Accessible name, e.g. "Ширина правой панели" */
  label: string
  /** Extra classes for the 1px wrapper, e.g. to add a margin */
  className?: string
}

/**
 * The 1px line between two panes, with a 9px hit area for the pointer. Grew out of the
 * divider in split-view-container. It reports plain pixel offsets and keeps no layout
 * state of its own. A click closes nothing: only a drag or a double click does anything.
 */
export function PaneSplitter({
  orientation,
  onDragStart,
  onDrag,
  onDragEnd,
  onDoubleClick,
  label,
  className,
}: PaneSplitterProps) {
  const vertical = orientation === "vertical"
  const [dragging, setDragging] = useState(false)
  const abortRef = useRef<AbortController | null>(null)

  // The callbacks change on every render of the owner; a drag in flight reads the latest ones
  const latest = useRef({ onDragStart, onDrag, onDragEnd })
  latest.current = { onDragStart, onDrag, onDragEnd }

  useEffect(() => () => abortRef.current?.abort(), [])

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()

      const start = vertical ? event.clientX : event.clientY
      const pointerId = event.pointerId
      const target = event.currentTarget

      target.setPointerCapture?.(pointerId)

      // Abort any previous drag session
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      const { signal } = controller

      let hasMoved = false
      let delta = 0

      const onMove = (e: PointerEvent) => {
        const offset = (vertical ? e.clientX : e.clientY) - start
        if (!hasMoved) {
          if (Math.abs(offset) < DRAG_THRESHOLD) return
          hasMoved = true
          setDragging(true)
          latest.current.onDragStart?.()
        }
        delta = offset
        latest.current.onDrag(offset)
      }

      const finish = () => {
        controller.abort()
        if (target.hasPointerCapture?.(pointerId)) {
          target.releasePointerCapture(pointerId)
        }
        setDragging(false)
        if (hasMoved) latest.current.onDragEnd?.(delta)
      }

      document.addEventListener("pointermove", onMove, { signal })
      document.addEventListener("pointerup", finish, { once: true, signal })
      document.addEventListener("pointercancel", finish, { once: true, signal })
    },
    [vertical],
  )

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Enter") {
        if (onDoubleClick) {
          event.preventDefault()
          onDoubleClick()
        }
        return
      }
      const back = vertical ? "ArrowLeft" : "ArrowUp"
      const forward = vertical ? "ArrowRight" : "ArrowDown"
      if (event.key !== back && event.key !== forward) return
      event.preventDefault()
      const step = event.shiftKey ? KEYBOARD_STEP_LARGE : KEYBOARD_STEP
      const delta = event.key === forward ? step : -step
      latest.current.onDragStart?.()
      latest.current.onDrag(delta)
      latest.current.onDragEnd?.(delta)
    },
    [vertical, onDoubleClick],
  )

  return (
    <div
      className={cn(
        "group relative flex-shrink-0 z-10",
        vertical ? "w-px self-stretch" : "h-px self-stretch",
        className,
      )}
      style={{ touchAction: "none" }}
    >
      {/* The visible 1px line */}
      <div
        className={cn(
          "absolute inset-0 transition-colors",
          dragging ? "bg-foreground/25" : "bg-hairline group-hover:bg-hairline-strong",
        )}
      />

      {/* Hit area */}
      <div
        role="separator"
        aria-orientation={orientation}
        aria-label={label}
        tabIndex={0}
        data-pane-splitter={orientation}
        data-dragging={dragging || undefined}
        className={cn(
          "absolute",
          vertical
            ? "top-0 bottom-0 -left-1 w-[9px] cursor-col-resize"
            : "left-0 right-0 -top-1 h-[9px] cursor-row-resize",
        )}
        onPointerDown={handlePointerDown}
        onDoubleClick={onDoubleClick}
        onKeyDown={handleKeyDown}
      />
    </div>
  )
}
