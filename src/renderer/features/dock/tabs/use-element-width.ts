import { useLayoutEffect, useState, type RefObject } from "react"

/** Below this width of the tab the list and the content stack; from it they stand side by side. */
export const SIDE_BY_SIDE_MIN_WIDTH = 640

/** The width of an element, kept up to date by a ResizeObserver. 0 until the first measurement. */
export function useElementWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(el.getBoundingClientRect().width)
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width
      if (typeof next === "number") setWidth(next)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return width
}

/** Width 0 (not measured yet) counts as narrow: stacked is the safe first paint. */
export function isSideBySide(width: number): boolean {
  return width >= SIDE_BY_SIDE_MIN_WIDTH
}
