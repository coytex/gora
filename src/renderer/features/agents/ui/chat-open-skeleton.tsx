import { SkeletonRows } from "../../../components/ui/skeleton-list"
import { useT } from "../../../lib/i18n"
import { ChatMessagesSkeleton } from "./chat-messages-skeleton"

/**
 * What a chat shows while it has nothing stored to show: the chat's own layout (a title row, then a few message
 * bubbles), never a bare «Открываю чат». With `withHeader` it also draws the title row, for the places that have
 * no chat header yet (the Hub before its chat is known).
 */
export function ChatOpenSkeleton({ withHeader = false }: { withHeader?: boolean }) {
  const t = useT()
  return (
    <div data-chat-open-skeleton className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      {withHeader && (
        <div className="mx-auto w-full max-w-2xl shrink-0 px-2 pt-1">
          <SkeletonRows rows={1} variant="chat" label={t("chat.open.opening")} />
        </div>
      )}
      <div className="min-h-0 flex-1">
        <ChatMessagesSkeleton />
      </div>
    </div>
  )
}

/**
 * A chat is shown from what was stored while the server is asked whether it changed: one thin shimmer line along
 * the top of the feed, no text, no layout shift. Callers show it only after a short delay (`useDelayedFlag`).
 */
export function RefreshDot() {
  const t = useT()
  return (
    <div
      role="status"
      aria-label={t("chat.open.refreshing")}
      title={t("chat.open.refreshing")}
      data-chat-refresh
      className="gora-skeleton pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5"
    />
  )
}

/** The chat could not be loaded and nothing is stored for it. */
export function ChatOpenError({ onRetry }: { onRetry: () => void }) {
  const t = useT()
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
      <div className="text-body text-muted-foreground">{t("chat.open.failed")}</div>
      <button type="button" onClick={onRetry} className="h-8 rounded-md bg-primary px-3 text-body text-primary-foreground">
        {t("chat.open.retry")}
      </button>
    </div>
  )
}
