import type { QueryClient } from "@tanstack/react-query"

/** The window came back to the screen: open chats look at their transcript again (use-run-resume). */
export const CHATS_REFRESH_EVENT = "gora:chats-refresh"
export const FOCUS_REFRESH_MIN_MS = 3_000

interface FocusRefreshUtils {
  chats: { list: { invalidate(): unknown }; getPendingPlanApprovals: { invalidate(): unknown } }
}

let lastRefresh = 0

/**
 * Events can be missed while the window sleeps in the background (a dead socket, a sleeping laptop, a message that
 * arrived while the app was closed). Coming back to the app refetches the chat lists, every cached chat row and
 * asks each open chat to compare its transcript with the stored one. Throttled: focus and visibility fire together.
 */
export function refreshChatsNow(utils: FocusRefreshUtils, client: Pick<QueryClient, "invalidateQueries"> | null, now: number = Date.now()): boolean {
  if (now - lastRefresh < FOCUS_REFRESH_MIN_MS) return false
  lastRefresh = now
  void utils.chats.list.invalidate()
  void utils.chats.getPendingPlanApprovals.invalidate()
  if (client) void client.invalidateQueries({ queryKey: ["chatMeta"] })
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CHATS_REFRESH_EVENT))
  return true
}

export function resetFocusRefresh(): void {
  lastRefresh = 0
}

/** Wire the refresh to the window; returns the unsubscribe. */
export function installFocusRefresh(utils: FocusRefreshUtils, client: Pick<QueryClient, "invalidateQueries"> | null): () => void {
  const onFocus = () => { refreshChatsNow(utils, client) }
  const onVisible = () => { if (document.visibilityState === "visible") refreshChatsNow(utils, client) }
  window.addEventListener("focus", onFocus)
  document.addEventListener("visibilitychange", onVisible)
  return () => {
    window.removeEventListener("focus", onFocus)
    document.removeEventListener("visibilitychange", onVisible)
  }
}
