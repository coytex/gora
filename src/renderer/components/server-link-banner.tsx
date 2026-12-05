"use client"

import { Button } from "./ui/button"
import { LoaderCircle } from "../icons/gora"
import { trpc } from "../lib/trpc"
import { useT } from "../lib/i18n"

/**
 * Mid-session outage of a server that answered before: a compact line at the bottom, the app and its cached
 * data stay usable underneath (queries are paused by the tunnel-aware online manager and resume once when the
 * link is back). The full-screen ServerOfflineScreen is only for the first connection and for outages that
 * need the owner (revoked device, protocol mismatch).
 */
export function ServerLinkBanner() {
  const t = useT()
  const reconnect = trpc.runtimeTarget.reconnect.useMutation()
  return (
    <div
      role="status"
      aria-live="polite"
      data-server-link-banner
      className="fixed bottom-4 left-1/2 z-[150] flex -translate-x-1/2 items-center gap-2 rounded-md border border-hairline bg-background px-3 py-1.5 text-meta text-ink-secondary shadow-sm select-none"
    >
      <LoaderCircle className="size-3.5 animate-spin text-muted-foreground" aria-hidden />
      <span>{t("core.serverOffline.banner")}</span>
      <Button variant="ghost" size="sm" className="h-6 px-2" disabled={reconnect.isPending} onClick={() => reconnect.mutate()}>
        {t("core.serverOffline.bannerRetry")}
      </Button>
    </div>
  )
}
