"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { cn } from "../../lib/utils"

/**
 * Heavy content (an xterm, the Превью webview) must not remount and must never see a
 * zero size. Three pieces keep it that way:
 *
 * - DockPortalHost keeps its children mounted while hidden: visibility:hidden at the last
 *   non-zero size, never display:none and never 0 px (rule 15).
 * - canFit is the guard in front of xterm's fit(): only for a width above 50 px.
 * - DockPortalSource / DockPortalSlot are a reverse portal. The content is rendered once,
 *   into a stable DOM node, and a slot adopts that node. Moving a tab to the other half
 *   moves the node, the React tree below it stays the same instance.
 * - DockOverlayLayer / DockOverlaySlot never move the node at all, for a <webview>: Electron
 *   restarts a webview's guest page whenever its element is reparented, so «Превью» would
 *   reload on a move to the other half. The node stays in one layer of the row and is laid
 *   over whichever slot is on screen.
 */

/** fit() is called only for a width above this many px */
export const MIN_FIT_WIDTH = 50

export function canFit(width: number): boolean {
  return width > MIN_FIT_WIDTH
}

export interface DockPortalSize {
  width: number
  height: number
}

/**
 * The last size an element had while both sides were above zero. A hidden or collapsed
 * ancestor reports 0, which is never remembered.
 */
export function useLastNonZeroSize(
  ref: React.RefObject<HTMLElement | null>,
  onSize?: (size: DockPortalSize) => void,
): DockPortalSize {
  const [size, setSize] = useState<DockPortalSize>({ width: 0, height: 0 })
  const onSizeRef = useRef(onSize)
  onSizeRef.current = onSize

  useEffect(() => {
    const element = ref.current
    if (!element || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver((entries) => {
      const rect = entries[entries.length - 1]?.contentRect
      if (!rect || rect.width <= 0 || rect.height <= 0) return
      const next = { width: Math.round(rect.width), height: Math.round(rect.height) }
      setSize((prev) => (prev.width === next.width && prev.height === next.height ? prev : next))
      onSizeRef.current?.(next)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])

  return size
}

export interface DockPortalHostProps {
  /** On screen. When false the content stays mounted, invisible, at its last size */
  shown: boolean
  children: React.ReactNode
  className?: string
  /** Called with every non-zero size, the place to call fit() behind canFit */
  onSize?: (size: DockPortalSize) => void
}

/**
 * Fills its parent while shown. Hidden, it leaves the layout flow (absolute, so the
 * siblings take its space) and keeps the last non-zero width and height, so xterm and
 * the webview keep their size and scroll. The parent has to be `relative`.
 */
export function DockPortalHost({ shown, children, className, onSize }: DockPortalHostProps) {
  const ref = useRef<HTMLDivElement>(null)
  const last = useLastNonZeroSize(ref, onSize)

  return (
    <div
      ref={ref}
      data-dock-portal-host=""
      data-shown={shown}
      aria-hidden={!shown || undefined}
      inert={!shown}
      className={cn(
        shown
          ? "relative h-full w-full min-h-0 min-w-0"
          : "invisible pointer-events-none absolute left-0 top-0",
        className,
      )}
      style={shown ? undefined : { width: last.width || undefined, height: last.height || undefined }}
    >
      {children}
    </div>
  )
}

// ---------------------------------------------------------------------------------
// Reverse portal: one stable node per id, adopted by whichever slot is on screen
// ---------------------------------------------------------------------------------

const portalNodes = new Map<string, HTMLDivElement>()

/** The stable DOM node for an id. Created on first use, the same node afterwards */
export function getDockPortalNode(id: string): HTMLDivElement {
  let node = portalNodes.get(id)
  if (!node) {
    node = document.createElement("div")
    node.className = "h-full w-full min-h-0 min-w-0"
    node.dataset.dockPortal = id
    portalNodes.set(id, node)
  }
  return node
}

/** Forget a node, for content that is gone for good (a closed terminal scope) */
export function releaseDockPortalNode(id: string): void {
  const node = portalNodes.get(id)
  node?.remove()
  portalNodes.delete(id)
  overlayOwners.delete(id)
}

/**
 * Renders its children into the stable node of `id`. Mount it where it never unmounts
 * while the content should live, e.g. next to the docks, not inside a tab body.
 */
export function DockPortalSource({ id, children }: { id: string; children: React.ReactNode }) {
  return createPortal(children, getDockPortalNode(id), id)
}

/** Where the node of `id` is shown. Moving the slot elsewhere moves the node, not the tree */
export function DockPortalSlot({ id, className }: { id: string; className?: string }) {
  const slotRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const slot = slotRef.current
    if (!slot) return
    const node = getDockPortalNode(id)
    slot.appendChild(node)
    return () => {
      if (node.parentNode === slot) slot.removeChild(node)
    }
  }, [id])

  return <div ref={slotRef} data-dock-portal-slot={id} className={cn("h-full w-full min-h-0 min-w-0", className)} />
}

// ---------------------------------------------------------------------------------
// Overlay portal: the node stays in one layer, only its box follows the slot
// ---------------------------------------------------------------------------------

/** Which slot places the node of an id right now (the last one mounted wins), and how. */
const overlayOwners = new Map<string, { token: symbol; place: () => void }>()

/** Place every node again: the slots may have moved without changing size (a sibling group was resized, tabs swapped). */
export function placeAllOverlayNodes(): void {
  for (const owner of overlayOwners.values()) owner.place()
}

/**
 * Lay the node over `slot` (shown) or hide it at its last box (rule 15: visibility, never
 * display:none or 0 px). Coordinates are relative to the node's layer.
 */
export function placeOverlayNode(node: HTMLElement, slot: HTMLElement | null, shown: boolean): void {
  const style = node.style
  style.position = "absolute"
  if (shown && slot) {
    const layer = node.parentElement
    const rect = slot.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      const origin = layer?.getBoundingClientRect() ?? { left: 0, top: 0 }
      style.left = `${Math.round(rect.left - origin.left)}px`
      style.top = `${Math.round(rect.top - origin.top)}px`
      style.width = `${Math.round(rect.width)}px`
      style.height = `${Math.round(rect.height)}px`
    }
    style.visibility = "visible"
    style.pointerEvents = "auto"
    node.removeAttribute("inert")
    node.removeAttribute("aria-hidden")
    node.dataset.shown = "true"
    return
  }
  style.visibility = "hidden"
  style.pointerEvents = "none"
  node.setAttribute("inert", "")
  node.setAttribute("aria-hidden", "true")
  node.dataset.shown = "false"
}

/**
 * The stable home of the node of `id`: an empty layer over the row (the parent has to be
 * `relative`). Mount it where it lives as long as the content, next to DockPortalSource.
 */
export function DockOverlayLayer({
  id,
  className,
  rightDock = false,
}: {
  id: string
  className?: string
  /** The node is shown over the right dock: focus inside it counts as focus in that dock (Esc, level C, ⌘⇧↩) */
  rightDock?: boolean
}) {
  const layerRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const layer = layerRef.current
    if (!layer) return
    const node = getDockPortalNode(id)
    if (node.parentNode !== layer) layer.appendChild(node)
    // A slot that mounted first placed the node before it had a layer: place it again
    const replace = () => {
      const owner = overlayOwners.get(id)
      if (owner) owner.place()
      else placeOverlayNode(node, null, false)
    }
    replace()
    // The row changes size (window, projects list): the slot may move without changing its own size
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(replace)
    observer?.observe(layer)
    window.addEventListener("resize", replace)
    return () => {
      observer?.disconnect()
      window.removeEventListener("resize", replace)
      if (node.parentNode === layer) layer.removeChild(node)
    }
  }, [id])
  return (
    <div
      ref={layerRef}
      data-dock-overlay-layer={id}
      data-right-dock-overlay={rightDock ? "" : undefined}
      className={cn("pointer-events-none absolute inset-0 overflow-hidden", className)}
    />
  )
}

/**
 * Where the node of `id` is shown. The node is not moved here: it is laid over this slot
 * while `shown`, and follows the slot's size and the row's size. A slot that unmounts or
 * hides leaves the node invisible at its last box.
 */
export function DockOverlaySlot({ id, shown, className }: { id: string; shown: boolean; className?: string }) {
  const slotRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const slot = slotRef.current
    if (!slot) return
    const node = getDockPortalNode(id)
    const token = Symbol(id)
    const place = () => {
      if (overlayOwners.get(id)?.token === token) placeOverlayNode(node, slot, shown)
    }
    overlayOwners.set(id, { token, place })
    place()
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place)
    observer?.observe(slot)
    return () => {
      observer?.disconnect()
      if (overlayOwners.get(id)?.token === token) {
        overlayOwners.delete(id)
        placeOverlayNode(node, null, false)
      }
    }
  }, [id, shown])

  return <div ref={slotRef} data-dock-portal-slot={id} className={cn("h-full w-full min-h-0 min-w-0", className)} />
}
