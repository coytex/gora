/**
 * Pointer drag for the «Рост» page. One engine for two lists: habits move
 * between goal groups (and «Просто привычки») and reorder inside them; goal
 * groups reorder among themselves. The DOM is measured through data
 * attributes on each pointer move, the slot is resolved by the pure
 * `resolveDropTarget`, and the caller commits on release.
 *
 *   data-growth-group="<goalId|LOOSE>"  a habit drop zone
 *   data-growth-habit="<habitId>"       a row inside it
 *   data-growth-goals                   the goal list
 *   data-growth-goal="<goalId>"         a goal block inside it
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import { resolveDropTarget, type DropTarget, type DropZone } from "./growth-helpers"

export type DragKind = "habit" | "goal"

export type DragState = {
  kind: DragKind
  id: string
  label: string
  x: number
  y: number
  target: DropTarget | null
}

const GOALS_ZONE = "__goals__"
const THRESHOLD_PX = 4

function measure(kind: DragKind, root: HTMLElement): DropZone[] {
  if (kind === "goal") {
    const list = root.querySelector<HTMLElement>("[data-growth-goals]")
    if (!list) return []
    const rect = list.getBoundingClientRect()
    const rows = Array.from(list.querySelectorAll<HTMLElement>("[data-growth-goal]")).map((el) => {
      const r = el.getBoundingClientRect()
      return { id: el.dataset.growthGoal!, top: r.top, bottom: r.bottom }
    })
    return [{ group: GOALS_ZONE, top: rect.top, bottom: rect.bottom, rows }]
  }
  return Array.from(root.querySelectorAll<HTMLElement>("[data-growth-group]")).map((zone) => {
    const r = zone.getBoundingClientRect()
    const rows = Array.from(zone.querySelectorAll<HTMLElement>("[data-growth-habit]")).map((el) => {
      const rr = el.getBoundingClientRect()
      return { id: el.dataset.growthHabit!, top: rr.top, bottom: rr.bottom }
    })
    return { group: zone.dataset.growthGroup!, top: r.top, bottom: r.bottom, rows }
  })
}

/** Scroll the page container when the pointer hovers near its edges. */
function autoScroll(scroller: HTMLElement, y: number) {
  const rect = scroller.getBoundingClientRect()
  const edge = 56
  if (y < rect.top + edge) scroller.scrollBy({ top: -12 })
  else if (y > rect.bottom - edge) scroller.scrollBy({ top: 12 })
}

type Handlers = {
  onDropHabit: (habitId: string, target: DropTarget) => void
  onDropGoal: (goalId: string, index: number) => void
}

export function useGrowthDrag(rootRef: React.RefObject<HTMLElement | null>, scrollerRef: React.RefObject<HTMLElement | null>, handlers: Handlers) {
  const [drag, setDrag] = useState<DragState | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const originRef = useRef<{ x: number; y: number } | null>(null)
  const movedRef = useRef(false)
  const handlersRef = useRef(handlers)
  handlersRef.current = handlers

  const commit = useCallback((state: DragState | null) => {
    if (!state || !state.target || !movedRef.current) return
    if (state.kind === "habit") handlersRef.current.onDropHabit(state.id, state.target)
    else handlersRef.current.onDropGoal(state.id, state.target.index)
  }, [])

  useEffect(() => {
    if (!drag) return
    const onMove = (e: PointerEvent) => {
      const current = dragRef.current
      const root = rootRef.current
      if (!current || !root) return
      const origin = originRef.current
      if (!movedRef.current && origin && Math.hypot(e.clientX - origin.x, e.clientY - origin.y) < THRESHOLD_PX) return
      movedRef.current = true
      if (scrollerRef.current) autoScroll(scrollerRef.current, e.clientY)
      const target = resolveDropTarget(measure(current.kind, root), e.clientY, current.id)
      const next = { ...current, x: e.clientX, y: e.clientY, target }
      dragRef.current = next
      setDrag(next)
    }
    const onUp = () => {
      commit(dragRef.current)
      dragRef.current = null
      originRef.current = null
      movedRef.current = false
      setDrag(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      dragRef.current = null
      originRef.current = null
      movedRef.current = false
      setDrag(null)
    }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onUp)
    window.addEventListener("keydown", onKey)
    return () => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onUp)
      window.removeEventListener("keydown", onKey)
    }
  }, [drag != null, rootRef, scrollerRef, commit]) // eslint-disable-line react-hooks/exhaustive-deps -- subscribe once per drag

  const start = useCallback((kind: DragKind, id: string, label: string, e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const state: DragState = { kind, id, label, x: e.clientX, y: e.clientY, target: null }
    dragRef.current = state
    originRef.current = { x: e.clientX, y: e.clientY }
    movedRef.current = false
    setDrag(state)
  }, [])

  /** The dragged thing is visibly moving (past the click threshold). */
  const active = drag != null && drag.target != null

  return { drag: active ? drag : null, start }
}
