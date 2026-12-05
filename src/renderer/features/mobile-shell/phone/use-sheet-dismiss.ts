import { useCallback, useRef, type PointerEvent as ReactPointerEvent } from "react"

/**
 * Swipe-down-to-close for a sheet: put the returned handlers on the drag handle (and header). The panel follows the finger
 * (`translateY`), then either closes (dragged more than 96px, or flicked fast) or springs back.
 */
export function useSheetDismiss(getPanel: (target: HTMLElement) => HTMLElement | null, onDismiss: () => void) {
  const drag = useRef<{ startY: number; lastY: number; lastT: number; velocity: number; panel: HTMLElement; id: number } | null>(null)
  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 && event.pointerType === "mouse") return
    // Buttons in the header (✕) keep their own click
    if ((event.target as HTMLElement).closest("button, a, input, [role=button]")) return
    const panel = getPanel(event.currentTarget)
    if (!panel) return
    drag.current = { startY: event.clientY, lastY: event.clientY, lastT: event.timeStamp, velocity: 0, panel, id: event.pointerId }
    event.currentTarget.setPointerCapture?.(event.pointerId)
    panel.style.transition = "none"
  }, [getPanel])
  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current
    if (!d || d.id !== event.pointerId) return
    const dy = Math.max(0, event.clientY - d.startY)
    const dt = Math.max(1, event.timeStamp - d.lastT)
    d.velocity = (event.clientY - d.lastY) / dt
    d.lastY = event.clientY
    d.lastT = event.timeStamp
    d.panel.style.transform = `translateY(${dy}px)`
  }, [])
  const end = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current
    if (!d || d.id !== event.pointerId) return
    drag.current = null
    const dy = Math.max(0, event.clientY - d.startY)
    d.panel.style.transition = ""
    if (dy > 96 || (dy > 24 && d.velocity > 0.6)) onDismiss()
    else d.panel.style.transform = ""
  }, [onDismiss])
  return { onPointerDown, onPointerMove, onPointerUp: end, onPointerCancel: end }
}
