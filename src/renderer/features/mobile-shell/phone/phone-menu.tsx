import { useCallback, useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { appStore } from "../../../lib/jotai-store"
import { useViewportClass } from "../viewport"
import { acquireSheetEntry, forgetSheetEntry, phoneNavAtom, releaseSheetEntry, requestSheetBack } from "./phone-nav"
import { useSheetDismiss } from "./use-sheet-dismiss"

/** Asks the Radix layer that is open to close, the way its own Escape handler does (it listens on the document). */
function closeRadixLayer() {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
}

/**
 * The phone menu adapter: Radix menus and popovers rendered as bottom sheets. Two parts, because a Radix content WRAPPER
 * function runs even while the menu is closed (only Radix's own Content renders nothing then):
 *
 *   const sheet = usePhoneMenuProps()                       // pure: className + data attribute, empty off phone
 *   <Content className={cn(base, sheet.className)} {...sheet.contentProps}>
 *     <PhoneMenuChrome />                                   // mounts only while the menu is open: history entry, grabber, scrim
 *     {children}
 *   </Content>
 *
 * The sheet look itself is `[data-phone-menu]` in phone-sheets.css. Off phone nothing renders and nothing changes.
 */
export function usePhoneMenuProps(options: { dialog?: boolean; enabled?: boolean } = {}) {
  const phone = useViewportClass() === "phone" && options.enabled !== false
  if (!phone) return { phone, className: "", contentProps: {} as Record<string, unknown> }
  // A dialog (Dialog, AlertDialog) is already fixed-positioned by its own classes: phone-sheets.css pins it to the bottom edge
  return options.dialog
    ? { phone, className: "gora-pm gora-pd", contentProps: { "data-phone-menu": "", "data-phone-dialog": "" } as Record<string, unknown> }
    : { phone, className: "gora-pm", contentProps: { "data-phone-menu": "" } as Record<string, unknown> }
}

/** Put as the first child of a Radix menu content. On phone: claims a history entry (Back closes the menu), draws the grabber and the scrim. */
export function PhoneMenuChrome({ enabled = true }: { enabled?: boolean } = {}) {
  const phone = useViewportClass() === "phone" && enabled
  const token = useRef(Symbol("phone-menu")).current
  const topRef = useRef<HTMLDivElement>(null)
  // Radix Select renders its children into a detached fragment while it is closed (to read its items): that is not an open menu
  const [live, setLive] = useState(false)
  useEffect(() => { setLive(Boolean(topRef.current?.isConnected)) }, [])
  useEffect(() => {
    if (!phone || !live) return
    const depth = acquireSheetEntry(token)
    const off = appStore.sub(phoneNavAtom, () => {
      if (appStore.get(phoneNavAtom).sheets < depth) { forgetSheetEntry(token); closeRadixLayer() }
    })
    return () => { off(); releaseSheetEntry(token) }
  }, [phone, live, token])
  const getPanel = useCallback((target: HTMLElement) => target.closest<HTMLElement>("[data-phone-menu]"), [])
  const dismiss = useSheetDismiss(getPanel, requestSheetBack)
  if (!phone) return null
  return (
    <>
      <div ref={topRef} className="gora-pm-top" {...dismiss}><span className="gora-ps-grab" aria-hidden="true" /></div>
      {typeof document === "undefined" || !live ? null : createPortal(<div className="gora-ps-scrim gora-pm-scrim" aria-hidden="true" />, document.body)}
    </>
  )
}
