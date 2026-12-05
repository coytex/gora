import { useCallback, useEffect, useRef, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { appStore } from "../../../lib/jotai-store"
import { X } from "../../../icons/gora"
import { cn } from "../../../lib/utils"
import { useT } from "../../../lib/i18n"
import { acquireSheetEntry, forgetSheetEntry, phoneNavAtom, releaseSheetEntry, requestSheetBack } from "./phone-nav"
import { useSheetDismiss } from "./use-sheet-dismiss"

export interface PhoneSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The title in the header row; without one the sheet has only the drag handle (and a ✕ when `closable`). */
  title?: ReactNode
  /** Accessible name when there is no visible title. */
  label?: string
  /** A ✕ in the header (default true). */
  closable?: boolean
  className?: string
  bodyClassName?: string
  children: ReactNode
}

const FOCUSABLE = 'a[href], button:not([disabled]):not([hidden]), input:not([disabled]):not([hidden]), textarea:not([disabled]):not([hidden]), select:not([disabled]):not([hidden]), [tabindex]:not([tabindex="-1"]):not([hidden])'

/**
 * The phone's bottom sheet: a drag handle, swipe-down to close, system Back closes it (it owns one history entry while open),
 * safe-area padding, a focus trap with focus return, Escape and a tap on the scrim close it. Rows inside should be 52px.
 */
export function PhoneSheet({ open, onOpenChange, title, label, closable = true, className, bodyClassName, children }: PhoneSheetProps) {
  const t = useT()
  const panelRef = useRef<HTMLDivElement>(null)
  const token = useRef(Symbol("phone-sheet")).current
  const depth = useRef(0)
  const onOpenChangeRef = useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange

  // One history entry while open: Back (popstate) lowers the snapshot's sheet count below ours, which closes this sheet
  useEffect(() => {
    if (!open) return
    depth.current = acquireSheetEntry(token)
    const off = appStore.sub(phoneNavAtom, () => {
      if (appStore.get(phoneNavAtom).sheets < depth.current) { forgetSheetEntry(token); onOpenChangeRef.current(false) }
    })
    return () => { off(); releaseSheetEntry(token) }
  }, [open, token])

  // Focus: into the sheet on open, back to where it was on close; Tab stays inside; Escape closes
  useEffect(() => {
    if (!open) return
    const before = document.activeElement as HTMLElement | null
    const panel = panelRef.current
    const first = panel?.querySelector<HTMLElement>(FOCUSABLE)
    ;(first ?? panel)?.focus({ preventScroll: true })
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.stopPropagation(); requestSheetBack(); return }
      if (event.key !== "Tab" || !panel) return
      const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.closest("[hidden]"))
      if (!items.length) { event.preventDefault(); panel.focus(); return }
      const firstItem = items[0]!
      const lastItem = items[items.length - 1]!
      if (event.shiftKey && (document.activeElement === firstItem || document.activeElement === panel)) { event.preventDefault(); lastItem.focus() }
      else if (!event.shiftKey && document.activeElement === lastItem) { event.preventDefault(); firstItem.focus() }
      else if (!panel.contains(document.activeElement)) { event.preventDefault(); firstItem.focus() }
    }
    document.addEventListener("keydown", onKey, true)
    return () => {
      document.removeEventListener("keydown", onKey, true)
      if (before && document.contains(before)) before.focus({ preventScroll: true })
    }
  }, [open])

  const getPanel = useCallback((target: HTMLElement) => target.closest<HTMLElement>("[data-phone-sheet]"), [])
  const dismiss = useSheetDismiss(getPanel, requestSheetBack)
  if (!open || typeof document === "undefined") return null
  return createPortal(
    <div className="gora-ps-root" data-phone-sheet-root="">
      <div className="gora-ps-scrim" onClick={requestSheetBack} aria-hidden="true" />
      <div ref={panelRef} className={cn("gora-ps", className)} data-phone-sheet="" role="dialog" aria-modal="true" aria-label={label ?? (typeof title === "string" ? title : undefined)} tabIndex={-1}>
        <div className="gora-ps-top" {...dismiss}>
          <span className="gora-ps-grab" aria-hidden="true" />
          {(title || closable) && (
            <div className="gora-ps-head">
              <span className="gora-ps-title">{title}</span>
              {closable && <button type="button" className="gora-ps-close" aria-label={t("phoneShell.close")} onClick={requestSheetBack}><X size={20} /></button>}
            </div>
          )}
        </div>
        <div className={cn("gora-ps-body", bodyClassName)}>{children}</div>
      </div>
    </div>,
    document.body,
  )
}

/** A 52px sheet row: icon, label, optional trailing node. Use for menus rendered as sheets. */
export function PhoneSheetRow({ icon, children, trailing, onClick, danger, selected, disabled }: { icon?: ReactNode; children: ReactNode; trailing?: ReactNode; onClick?: () => void; danger?: boolean; selected?: boolean; disabled?: boolean }) {
  return (
    <button type="button" className="gora-ps-row" data-danger={danger || undefined} data-selected={selected || undefined} disabled={disabled} onClick={onClick}>
      {icon}
      <span className="gora-ps-row-label">{children}</span>
      {trailing}
    </button>
  )
}
