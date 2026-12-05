import { useEffect, type RefObject } from "react"
import type { DockFocusRequest } from "../dock-atoms"
import type { TabId } from "../dock-model"
import { useDockFocusRequest } from "../use-dock"

/** The last request each tab has taken, so a request is acted on once, even if the tab mounts after it. */
const consumed = new Map<TabId, number>()

export interface FocusOnRequestOptions {
  /** What to focus instead of `[data-dock-focus]`, e.g. the xterm's input */
  selector?: string
  /** The chat this instance of the tab shows: a request for another chat is not for it */
  chatId?: string | null
}

/**
 * Is this request for this instance of the tab? A request names the chat it was made in; another chat's instance
 * (the Hub chat view kept alive behind the workspace, say) leaves it. A request without a chat fits any.
 */
export function isRequestForChat(request: Pick<DockFocusRequest, "chatId">, chatId: string | null | undefined): boolean {
  return !request.chatId || !chatId || request.chatId === chatId
}

/** Out of sight or inert: focus() would fail silently there, so the request is left for the instance on screen. */
function cannotTakeFocus(root: HTMLElement): boolean {
  return !!root.closest("[inert], [aria-hidden='true']")
}

/**
 * «Открыть X» moves focus into the tab (rule 3c). The dock publishes a focus request with a growing nonce; the tab
 * focuses its first element marked `data-dock-focus`, or its own root (give it `tabIndex={-1}`), once per request.
 * A tab that mounts because of the request takes it on mount, and a later remount does not take it again. Only the
 * instance of the requested chat that can take focus consumes the request.
 */
export function useFocusOnRequest(
  tab: TabId,
  rootRef: RefObject<HTMLElement | null>,
  selectorOrOptions: string | FocusOnRequestOptions = {},
): void {
  const options = typeof selectorOrOptions === "string" ? { selector: selectorOrOptions } : selectorOrOptions
  const selector = options.selector ?? "[data-dock-focus]"
  const chatId = options.chatId
  const request = useDockFocusRequest(tab)
  useEffect(() => {
    if (!request || (consumed.get(tab) ?? 0) >= request.nonce) return
    if (!isRequestForChat(request, chatId)) return
    const root = rootRef.current
    if (!root || cannotTakeFocus(root)) return
    consumed.set(tab, request.nonce)
    const target = root.querySelector<HTMLElement>(selector) ?? root
    target.focus({ preventScroll: true })
  }, [request, tab, rootRef, selector, chatId])
}
