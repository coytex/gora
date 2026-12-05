/**
 * The data of Главная: the day's summary line and the «На сегодня» list. The queries are the Today page's own (the same
 * keys, so the cache is shared): `diary.todayOverview`, `calendar.entriesList`, `reminders.list`; ticking a habit, a board
 * task or a reminder uses the same mutations.
 */
import { useAtomValue } from "jotai"
import { useCallback, useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { moodLine, type MoodInput } from "../../../../../../shared/today-mood"
import { isModuleOn } from "../../../../../../shared/modules"
import { currentIntlLocale, useT } from "../../../../../lib/i18n"
import { trpc } from "../../../../../lib/trpc"
import { modulesConfigAtom } from "../../../../modules/modules-state"
import { countEventsLeft, formatTime, nextEventTime, toDate } from "../../../../dashboard/today/today-helpers"
import type { DayItem } from "./format"
import { sortDay } from "./format"

const toYmd = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`

function dayRange(now: Date) {
  const start = new Date(now); start.setHours(0, 0, 0, 0)
  const end = new Date(now); end.setHours(23, 59, 59, 999)
  return { startMs: start.getTime(), endMs: end.getTime(), today: toYmd(now) }
}

/** `now`, refreshed every minute and when the page returns to the screen. */
function useMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const tick = () => setNow(new Date())
    const id = setInterval(tick, 60_000)
    document.addEventListener("visibilitychange", tick)
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", tick) }
  }, [])
  return now
}

export interface PhoneToday {
  now: Date
  loading: boolean
  /** One factual sentence about the day, or null. */
  fact: string | null
  items: DayItem[]
  busy: boolean
  toggle: (item: DayItem) => void
}

export function usePhoneToday(): PhoneToday {
  const t = useT()
  const now = useMinuteClock()
  const modules = useAtomValue(modulesConfigAtom)
  const calendarOn = isModuleOn(modules, "calendar")
  const boardsOn = isModuleOn(modules, "boards")
  const growthOn = isModuleOn(modules, "growth")
  const utils = trpc.useUtils()
  const dayKey = toYmd(now)
  const range = useMemo(() => dayRange(new Date()), [dayKey]) // eslint-disable-line react-hooks/exhaustive-deps -- recompute per day

  const overviewInput = useMemo(() => ({ today: range.today, startMs: range.startMs, endMs: range.endMs }), [range])
  const overviewQuery = trpc.diary.todayOverview.useQuery(overviewInput, { staleTime: 15_000, refetchOnWindowFocus: true })
  const overview = overviewQuery.data
  const entriesQuery = trpc.calendar.entriesList.useQuery({ from: range.startMs, to: range.endMs }, { enabled: calendarOn || boardsOn })
  const remindersQuery = trpc.reminders.list.useQuery({}, { staleTime: 60_000, refetchOnWindowFocus: true })

  const refresh = useCallback(() => {
    void utils.diary.todayOverview.invalidate()
    void utils.calendar.entriesList.invalidate()
    void utils.reminders.invalidate()
  }, [utils])
  const fail = (error: { message: string }) => toast.error(error.message)
  const logToggle = trpc.habits.logToggle.useMutation({ onSuccess: () => { refresh(); void utils.habits.logsList.invalidate() }, onError: fail })
  const updateTask = trpc.boards.tasksUpdate.useMutation({ onSuccess: refresh, onError: fail })
  const completeReminder = trpc.reminders.complete.useMutation({ onSuccess: refresh, onError: fail })

  const nowMs = now.getTime()
  const entries = entriesQuery.data ?? []
  const locale = currentIntlLocale()

  const items = useMemo(() => {
    const out: DayItem[] = []
    for (const entry of entries) {
      const start = toDate(entry.startAt)
      const end = toDate(entry.endAt)
      const at = start?.getTime() ?? 0
      if (entry.kind === "event") {
        const allDay = entry.allDay === 1
        const bits: string[] = []
        if (end && start && end.getTime() > start.getTime() && !allDay) bits.push(t("phoneHome.home.until", { time: formatTime(end) }))
        const place = (entry as { location?: string | null }).location
        if (place) bits.push(place)
        out.push({ key: `event:${entry.sourceId}`, kind: "event", time: allDay ? t("phoneHome.home.allDay") : start ? formatTime(start) : "", title: entry.title, sub: bits.join(" · "), urgent: false, done: Boolean(end && end.getTime() < nowMs), streak: null, sourceId: null, at: allDay ? 1 : at })
      } else {
        const done = entry.completed === 1
        const late = !done && at > 0 && at < nowMs
        out.push({ key: `task:${entry.sourceId}`, kind: "task", time: "", title: entry.title, sub: start ? t("phoneHome.home.until", { time: formatTime(start) }) : "", urgent: late || (!done && at > 0 && at - nowMs < 3 * 3_600_000), done, streak: null, sourceId: entry.sourceId, at: 0 })
      }
    }
    for (const reminder of remindersQuery.data ?? []) {
      if (reminder.status !== "open") continue
      const due = (reminder.snoozedUntil && reminder.snoozedUntil > reminder.dueAt ? reminder.snoozedUntil : reminder.dueAt).getTime()
      if (due > range.endMs) continue
      const late = due < nowMs
      out.push({ key: `reminder:${reminder.id}`, kind: "reminder", time: "", title: reminder.title, sub: late ? t("phoneHome.home.overdue") : t("phoneHome.home.until", { time: formatTime(new Date(due)) }), urgent: true, done: false, streak: null, sourceId: reminder.id, at: 0 })
    }
    if (growthOn) {
      for (const habit of overview?.habits ?? []) {
        if (!habit.dueToday && !habit.doneToday) continue
        out.push({ key: `habit:${habit.id}`, kind: "habit", time: "", title: habit.name, sub: "", urgent: false, done: habit.doneToday, streak: habit.streak > 0 ? habit.streak : null, sourceId: habit.id, at: 0 })
      }
    }
    return sortDay(out)
  }, [entries, remindersQuery.data, overview?.habits, growthOn, nowMs, range.endMs, t, locale])

  const fact = useMemo(() => {
    if (!overview) return null
    const followUps = overview.people.followUps
    const left = countEventsLeft(entries, nowMs)
    return moodLine({
      hour: now.getHours(),
      isWeekend: overview.isWeekend,
      ring: overview.ring,
      eventsLeft: left,
      nextEventTime: nextEventTime(entries, nowMs),
      followUps: followUps.length,
      followUpName: followUps[0]?.name ?? null,
      birthdayToday: overview.people.birthdays.find((b) => b.inDays === 0)?.name ?? null,
      topGoal: overview.goals[0]?.title ?? null,
      milestone: overview.milestone ? { name: overview.milestone.name, streak: overview.milestone.streak } : null,
    } satisfies MoodInput, t)
  }, [overview, entries, nowMs, now, t])

  const toggle = useCallback((item: DayItem) => {
    if (!item.sourceId) return
    if (item.kind === "habit") logToggle.mutate({ habitId: item.sourceId, date: range.today })
    else if (item.kind === "task") updateTask.mutate({ id: item.sourceId, completed: item.done ? 0 : 1 })
    else if (item.kind === "reminder") completeReminder.mutate({ id: item.sourceId })
  }, [logToggle, updateTask, completeReminder, range.today])

  return { now, loading: overviewQuery.isLoading && !overview, fact, items, busy: logToggle.isPending || updateTask.isPending || completeReminder.isPending, toggle }
}
