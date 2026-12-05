"use client"

import { useEffect, useRef } from "react"
import { useSetAtom } from "jotai"
import { desktopViewAtom } from "../agents/atoms"
import { trpc } from "../../lib/trpc"
import { translate } from "../../lib/i18n"

const POLL_MS = 60_000
const SEEN_KEY = "automations:notified-until"

/**
 * Desktop notifications for finished automation runs whose automation has «Уведомление на компьютере» on. The server
 * keeps the feed (`automations.finishedSince`); this window remembers how far it has told the owner, so a run is
 * announced once, also across restarts of the app.
 */
export function useAutomationNotifier() {
  const setDesktop = useSetAtom(desktopViewAtom)
  // A click on the notification opens «Автоматизации».
  useEffect(() => {
    const off = window.desktopApi?.onNotificationAction?.(({ tag }) => { if (tag.startsWith("automation:")) setDesktop("automations") })
    return () => off?.()
  }, [setDesktop])
  const since = useRef<number>(Date.now())
  useEffect(() => {
    try {
      const stored = Number(localStorage.getItem(SEEN_KEY))
      // Never announce what finished long before the app was opened.
      if (Number.isFinite(stored) && stored > Date.now() - 6 * 3_600_000) since.current = stored
    } catch { /* in-memory only */ }
  }, [])
  const feed = trpc.automations.finishedSince.useQuery({ since: since.current }, { refetchInterval: POLL_MS, retry: false, refetchOnWindowFocus: true })
  useEffect(() => {
    const items = feed.data ?? []
    if (!items.length) return
    const api = window.desktopApi
    for (const item of items) {
      if (item.finishedAt <= since.current) continue
      void api?.showActionNotification?.({
        tag: `automation:${item.runId}`,
        title: translate(item.status === "done" ? "automations.notify.done" : "automations.notify.failed", { name: item.name }),
        body: item.result ?? "",
        actions: [{ id: "open", label: translate("automations.notify.open") }],
      })
    }
    since.current = Math.max(since.current, ...items.map((item) => item.finishedAt))
    try { localStorage.setItem(SEEN_KEY, String(since.current)) } catch { /* ignore */ }
  }, [feed.data])
}
