"use client"

import { useEffect, useRef } from "react"
import { useSetAtom } from "jotai"
import { trpc } from "../../lib/trpc"
import { dashboardSectionAtom, rootViewAtom } from "../agents/atoms"
import { appStore } from "../../lib/jotai-store"
import { guardSection, modulesConfigAtom } from "../modules/modules-state"
import { translate } from "../../lib/i18n"
import { dueNow, loadFired, nextDueIn, notificationKey, notificationText, saveFired, type FeedItem } from "./reminder-schedule"

/** The feed covers hours ahead and due items fire from timers set on it, so it is read every few minutes (and on focus). */
const FEED_POLL_MS = 5 * 60_000
const FIRED_KEY = "reminders:fired-notifications"
const WINDOW_MS = 6 * 3_600_000

/**
 * Desktop notifications for reminders and calendar alerts from the synced
 * `reminders.upcoming` feed: «Готово» completes, «Отложить» snoozes 10 min,
 * a click opens «Сегодня».
 */
export function useReminderNotifier() {
  const utils = trpc.useUtils()
  const complete = trpc.reminders.complete.useMutation({ onSuccess: () => void utils.reminders.invalidate() })
  const snooze = trpc.reminders.snooze.useMutation({ onSuccess: () => void utils.reminders.invalidate() })
  const setRoot = useSetAtom(rootViewAtom)
  const setSection = useSetAtom(dashboardSectionAtom)
  const window0 = useRef({ from: Date.now() - 10 * 60_000 })
  const feed = trpc.reminders.upcoming.useQuery(
    { from: window0.current.from, to: window0.current.from + WINDOW_MS },
    { refetchInterval: FEED_POLL_MS, retry: false, refetchOnWindowFocus: true, select: (items) => items as FeedItem[] },
  )
  const fired = useRef<Set<string>>(new Set())
  useEffect(() => { try { fired.current = loadFired(localStorage.getItem(FIRED_KEY)) } catch { /* in-memory only */ } }, [])

  // Slide the window forward so the feed always covers the next hours.
  useEffect(() => {
    const timer = setInterval(() => { window0.current = { from: Date.now() - 10 * 60_000 }; void feed.refetch() }, 30 * 60_000)
    return () => clearInterval(timer)
  }, [feed])

  useEffect(() => {
    const items = feed.data ?? []
    const api = window.desktopApi
    if (!api?.showActionNotification) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const tick = () => {
      const now = Date.now()
      for (const item of dueNow(items, now, fired.current)) {
        fired.current.add(notificationKey(item))
        const text = notificationText(item)
        void api.showActionNotification({
          tag: `${item.kind}:${item.id}`, ...text,
          actions: item.kind === "reminder" ? [{ id: "done", label: translate("common.done") }, { id: "snooze", label: translate("shell.reminders.snooze") }] : [{ id: "open", label: translate("common.open") }],
        })
      }
      try { localStorage.setItem(FIRED_KEY, saveFired(fired.current)) } catch { /* ignore */ }
      const wait = nextDueIn(items, Date.now(), fired.current)
      if (wait !== null) timer = setTimeout(tick, Math.min(wait + 250, 2_147_000_000))
    }
    tick()
    return () => { if (timer) clearTimeout(timer) }
  }, [feed.data])

  useEffect(() => {
    const off = window.desktopApi?.onNotificationAction?.(({ tag, actionId }) => {
      const [kind, id] = tag.split(":")
      // An automation's notification has its own listener (automations/use-automation-notifier).
      if (!id || kind === "automation") return
      if (kind === "reminder" && actionId === "done") complete.mutate({ id })
      else if (kind === "reminder" && actionId === "snooze") snooze.mutate({ id, minutes: 10 })
      else { setRoot("dashboard"); setSection(guardSection(appStore.get(modulesConfigAtom), kind === "event" ? "calendar" : "today")) }
    })
    return () => off?.()
  }, [complete, snooze, setRoot, setSection])
}
