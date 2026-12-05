import { useCallback, useEffect, useRef, useState } from "react"

/** Below this width of the tab the detail panel stacks under the list; from it the panel stands to the right. */
export const STACK_BELOW = 760

/** Below this width the header keeps only the icon of «прочитано … назад» (the time moves into its tooltip). */
export const COMPACT_BELOW = 700

/** Not measured yet (0) is not compact: the first paint shows the whole line. */
export function isCompact(width: number): boolean {
  return width > 0 && width < COMPACT_BELOW
}

/** Below this width of the tab the switches of the header shorten (the service count, the plan icon, a short branch name). */
export const NARROW_BELOW = 700
/** Below this the active view drops its word and the branch its name: icons and numbers only. */
export const TINY_BELOW = 480

export const isNarrow = (width: number): boolean => width > 0 && width < NARROW_BELOW
export const isTiny = (width: number): boolean => width > 0 && width < TINY_BELOW

/** Width 0 (not measured yet) counts as narrow: stacked is the safe first paint. */
export function isStacked(width: number): boolean {
  return width < STACK_BELOW
}

/**
 * Width of an element through a callback ref: it attaches whenever the element mounts (also after an early return
 * that rendered a different root first), and re-attaches when the element is swapped. 0 until measured.
 */
export function useMeasuredWidth<T extends HTMLElement>(): [(el: T | null) => void, number] {
  const [width, setWidth] = useState(0)
  const observer = useRef<ResizeObserver | null>(null)
  const ref = useCallback((el: T | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (!el) return
    setWidth(el.getBoundingClientRect().width)
    if (typeof ResizeObserver === "undefined") return
    const next = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (typeof w === "number") setWidth(w)
    })
    next.observe(el)
    observer.current = next
  }, [])
  useEffect(() => () => observer.current?.disconnect(), [])
  return [ref, width]
}
