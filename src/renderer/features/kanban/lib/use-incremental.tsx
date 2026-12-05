import { useCallback, useEffect, useRef, useState } from "react"

/** Cards a column renders at first, and per «step» when the owner scrolls near the end. */
export const INITIAL_CARDS = 30
export const CARD_STEP = 30

/** How many of `total` items to render now, given the count already revealed. */
export function visibleCount(total: number, revealed: number): number {
  return Math.min(total, Math.max(revealed, 0))
}

/** Next revealed count after the end was reached. */
export function nextRevealed(revealed: number, total: number, step = CARD_STEP): number {
  return Math.min(total, revealed + step)
}

/**
 * Incremental rendering of a long list: render the first `INITIAL_CARDS`, and reveal more when the returned sentinel
 * (put it after the last rendered item, `key={shown}` so it re-observes after each step) comes within 600 px of the scroll viewport. Without IntersectionObserver
 * everything is shown. The count never shrinks while the list stays long, so scrolling back up keeps the cards.
 */
export function useIncrementalList(total: number, rootMode: "parent" | "viewport" = "parent", initial = INITIAL_CARDS) {
  const [revealed, setRevealed] = useState(initial)
  const observerRef = useRef<IntersectionObserver | null>(null)
  const supported = typeof IntersectionObserver !== "undefined"

  const sentinelRef = useCallback(
    (node: HTMLElement | null) => {
      observerRef.current?.disconnect()
      observerRef.current = null
      if (!node || !supported) return
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) setRevealed((count) => count + CARD_STEP)
        },
        { root: rootMode === "parent" ? node.parentElement : null, rootMargin: "600px 0px" },
      )
      observer.observe(node)
      observerRef.current = observer
    },
    [supported, rootMode],
  )
  useEffect(() => () => observerRef.current?.disconnect(), [])

  const shown = supported ? visibleCount(total, revealed) : total
  return { shown, hasMore: shown < total, sentinelRef }
}
