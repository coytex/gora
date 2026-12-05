"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useAtomValue, useSetAtom } from "jotai"
import { toast } from "sonner"
import { trpc } from "../../lib/trpc"
import { useT } from "../../lib/i18n"
import { selectedPersonIdAtom, type DashboardSection } from "../agents/atoms"
import { isModuleOn } from "../../../shared/modules"
import { modulesConfigAtom, useGuardedSetSection } from "../modules/modules-state"
import { documentNavigationRequestAtom } from "../diary/navigation-state"
import { useOpenLocalChat } from "../project-orchestrator/hooks"
import { DashboardHeader } from "./dashboard-header"
import { RemindersPanel } from "../reminders/reminders-panel"
import { Masthead } from "./today/masthead"
import { HabitChips } from "./today/habit-chips"
import { DayRows } from "./today/day-rows"
import { PeopleRows } from "./today/people-rows"
import { GoalRows } from "./today/goal-rows"
import { WeekAhead } from "./today/week-ahead"
import { AgentsNote, DiaryNote, MoneyNote, TipNote } from "./today/marginalia"
import { ConfettiBurst } from "./today/confetti-burst"
import { YesterdayNote } from "./today/yesterday-note"
import { analyticsDateAtom } from "./analytics/analytics-atoms"
import { yesterdayYmd } from "./analytics/analytics-helpers"
import { useDayAnalytics } from "./analytics/use-day-analytics"
import { countEventsLeft, diaryEntryTitle, formatTime, isLastDueHabitJustChecked, nextEventTime } from "./today/today-helpers"
import type { TodayOverview, TodayTip, TodayTipAction } from "./today/today-types"
import "./today/today.css"

const SECTIONS: DashboardSection[] = [
  "chat", "today", "people", "memory", "notes", "diary", "calendar", "habits", "goals", "finance", "boards", "files", "studio",
]

function isSection(value: string): value is DashboardSection {
  return (SECTIONS as string[]).includes(value)
}

function toYmd(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

function dayRange(now: Date) {
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  const end = new Date(now)
  end.setHours(23, 59, 59, 999)
  return { startMs: start.getTime(), endMs: end.getTime(), today: toYmd(now) }
}

/** A `now` that ticks once a minute (and on focus) so elapsed times and the day part stay honest. */
function useMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000)
    const onFocus = () => setNow(new Date())
    window.addEventListener("focus", onFocus)
    return () => {
      clearInterval(id)
      window.removeEventListener("focus", onFocus)
    }
  }, [])
  return now
}

/**
 * The Today page: a journal sheet. Masthead on top, then two equal columns on
 * one grid. Main: habits (+ month strip), the day's rows, reminders, the week
 * ahead, goals. Side: diary (quote + quick entry), people, money, agents, one
 * tip. Everything on it is a fact from the owner's data; sections with nothing
 * to say are not rendered.
 */
export function TodayView() {
  const t = useT()
  const setDashboardSection = useGuardedSetSection()
  // A widget of a module that is off is not drawn at all (the server leaves its data out of the overview as well).
  const modules = useAtomValue(modulesConfigAtom)
  const growthOn = isModuleOn(modules, "growth")
  const calendarOn = isModuleOn(modules, "calendar")
  const boardsOn = isModuleOn(modules, "boards")
  const spacesOn = isModuleOn(modules, "spaces")
  const analyticsOn = isModuleOn(modules, "analytics")
  const peopleOn = isModuleOn(modules, "people")
  const financeOn = isModuleOn(modules, "finance")
  const dayOn = calendarOn || boardsOn
  const setAnalyticsDate = useSetAtom(analyticsDateAtom)
  const setSelectedPersonId = useSetAtom(selectedPersonIdAtom)
  const requestDocument = useSetAtom(documentNavigationRequestAtom)
  const openLocalChat = useOpenLocalChat()
  const utils = trpc.useUtils()
  const now = useMinuteClock()

  // Day key drives the "today" range; refreshed at local midnight and when
  // the window regains focus (covers sleep/resume across midnight).
  const [dayKey, setDayKey] = useState(() => toYmd(new Date()))
  useEffect(() => {
    const refresh = () => setDayKey(toYmd(new Date()))
    const current = new Date()
    const nextMidnight = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1, 0, 0, 1)
    const timer = setTimeout(refresh, nextMidnight.getTime() - current.getTime())
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh()
    }
    window.addEventListener("focus", refresh)
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      clearTimeout(timer)
      window.removeEventListener("focus", refresh)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [dayKey])

  const range = useMemo(
    () => dayRange(new Date()),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- recompute per day
    [dayKey],
  )
  const overviewInput = useMemo(
    () => ({ today: range.today, startMs: range.startMs, endMs: range.endMs }),
    [range],
  )

  const overviewQuery = trpc.diary.todayOverview.useQuery(overviewInput, {
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    refetchInterval: (query) => ((query.state.data?.agents.length ?? 0) > 0 ? 30_000 : false),
  })
  const overview = overviewQuery.data
  const overviewLoading = overviewQuery.isLoading

  const { data: calendarEntries = [], isLoading: eventsLoading } = trpc.calendar.entriesList.useQuery({
    from: range.startMs,
    to: range.endMs,
  }, { enabled: dayOn })

  const { data: advice, isLoading: adviceLoading } = trpc.diary.adviceToday.useQuery(undefined, {
    staleTime: 60_000,
  })

  const invalidateOverview = useCallback(() => {
    void utils.diary.todayOverview.invalidate()
  }, [utils])

  // Hub (or another window) changed life data → refresh the overview.
  useEffect(() => {
    const api = window.desktopApi as { onLifeChanged?: (cb: () => void) => () => void }
    if (!api?.onLifeChanged) return
    return api.onLifeChanged(() => invalidateOverview())
  }, [invalidateOverview])

  const adviceRefresh = trpc.diary.adviceRefresh.useMutation({
    onSuccess: async (result) => {
      utils.diary.adviceToday.setData(undefined, result)
      await Promise.all([utils.diary.adviceToday.invalidate(), utils.diary.todayOverview.invalidate()])
    },
  })

  // Once per day: if no AI tip cached yet, generate quietly in the background.
  // The attempt is remembered per date for the session (survives remounts),
  // and automatic failures are silent.
  useEffect(() => {
    if (adviceLoading || !advice || advice.aiTip || adviceRefresh.isPending) return
    const attemptKey = `today:advice-auto:${advice.date}`
    try {
      if (sessionStorage.getItem(attemptKey)) return
      sessionStorage.setItem(attemptKey, "1")
    } catch {
      // storage unavailable — fall through and try once for this mount
    }
    adviceRefresh.mutate(undefined, {
      onError: (err) => {
        console.warn("[TodayView] auto advice refresh failed:", err.message)
      },
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one silent bootstrap when cache empty
  }, [advice?.date, advice?.aiTip, adviceLoading])

  // ── habits: optimistic toggle + confetti on the last due habit ──────────
  const [confettiBurst, setConfettiBurst] = useState(0)
  const celebratedRef = useRef<string | null>(null)

  const logToggle = trpc.habits.logToggle.useMutation({
    onMutate: async ({ habitId }) => {
      await utils.diary.todayOverview.cancel(overviewInput)
      const previous = utils.diary.todayOverview.getData(overviewInput)
      if (previous) {
        const celebrate =
          isLastDueHabitJustChecked(previous.habits, habitId) && celebratedRef.current !== previous.date
        utils.diary.todayOverview.setData(overviewInput, applyHabitToggle(previous, habitId))
        if (celebrate) {
          celebratedRef.current = previous.date
          setConfettiBurst((n) => n + 1)
        }
      }
      return { previous }
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous) utils.diary.todayOverview.setData(overviewInput, ctx.previous)
      toast.error(err.message || t("hub.todayView.habitFailed"))
    },
    onSettled: () => {
      void utils.diary.todayOverview.invalidate()
      void utils.habits.logsList.invalidate()
      void utils.habits.getGoodStatus.invalidate()
      void utils.habits.dueToday.invalidate()
    },
  })

  // ── board tasks ─────────────────────────────────────────────────────────
  const updateBoardTask = trpc.boards.tasksUpdate.useMutation({
    onSuccess: () => {
      void utils.calendar.entriesList.invalidate()
      invalidateOverview()
    },
    onError: (err) => toast.error(err.message || t("hub.todayView.taskFailed")),
  })

  // ── people ──────────────────────────────────────────────────────────────
  const clearFollowUp = trpc.people.update.useMutation({
    onSuccess: () => {
      void utils.people.followUpsDue.invalidate()
      void utils.people.list.invalidate()
      invalidateOverview()
    },
    onError: (err) => toast.error(err.message || t("hub.todayView.followUpFailed")),
  })
  const interactionAdd = trpc.people.interactionAdd.useMutation({
    onSuccess: async (_result, variables) => {
      await clearFollowUp.mutateAsync({ id: variables.personId, nextFollowUpAt: null })
      toast.success(t("hub.todayView.contactLogged"))
    },
    onError: (err) => toast.error(err.message || t("hub.todayView.contactFailed")),
  })
  const setHideFromHome = trpc.people.updateProfile.useMutation({
    onSuccess: () => {
      invalidateOverview()
      void utils.people.invalidate()
    },
    onError: (err) => toast.error(err.message || t("hub.todayView.settingFailed")),
  })
  const hidePerson = useCallback((personId: string, name: string) => {
    setHideFromHome.mutate({ personId, profile: { hideFromHome: true } }, {
      onSuccess: () => toast(t("hub.todayView.personHidden", { name }), {
        action: { label: t("hub.todayView.undo"), onClick: () => setHideFromHome.mutate({ personId, profile: { hideFromHome: false } }) },
      }),
    })
  }, [setHideFromHome, t])
  const peopleBusy = interactionAdd.isPending || clearFollowUp.isPending || setHideFromHome.isPending

  // ── diary quick entry ───────────────────────────────────────────────────
  const entryCreate = trpc.diary.entriesCreate.useMutation({
    onSuccess: () => {
      void utils.diary.invalidate()
      invalidateOverview()
      toast.success(t("hub.todayView.entrySaved"))
    },
    onError: (err) => toast.error(err.message || t("hub.todayView.entryFailed")),
  })
  const saveEntry = useCallback(
    async (text: string) => {
      await entryCreate.mutateAsync({ title: diaryEntryTitle(new Date()), contentMarkdown: text, content: text, spaceId: "diary-default" })
    },
    [entryCreate],
  )

  const openPerson = useCallback(
    (id: string) => {
      if (setDashboardSection("people")) setSelectedPersonId(id)
    },
    [setSelectedPersonId, setDashboardSection],
  )

  const openDiaryEntry = useCallback(
    (entryId: string) => {
      if (!setDashboardSection("diary")) return
      requestDocument({ spaceId: "diary-default", folderId: null, entryId, view: "editor" })
    },
    [requestDocument, setDashboardSection],
  )

  // ── reminders from the tip ──────────────────────────────────────────────
  const createReminder = trpc.reminders.create.useMutation({
    onSuccess: (_r, vars) => {
      void utils.reminders.invalidate()
      invalidateOverview()
      toast.success(t("hub.todayView.remindAt", { time: formatTime(new Date(vars.dueAt)) }))
    },
    onError: (err) => toast.error(err.message || t("hub.todayView.reminderFailed")),
  })

  const onTipAction = useCallback(
    (_tip: TodayTip, action: TodayTipAction) => {
      switch (action.type) {
        case "open":
          if (isSection(action.section)) setDashboardSection(action.section)
          return
        case "goal":
          setDashboardSection("goals")
          return
        case "person":
          openPerson(action.personId)
          return
        case "remind":
          createReminder.mutate({
            title: action.title,
            dueAt: Date.now() + 3 * 60 * 60 * 1000,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            source: "user",
          })
          return
      }
    },
    [setDashboardSection, openPerson, createReminder],
  )

  const nowMs = now.getTime()
  const eventsLeft = useMemo(() => countEventsLeft(calendarEntries, nowMs), [calendarEntries, nowMs])
  const nextEvent = useMemo(() => nextEventTime(calendarEntries, nowMs), [calendarEntries, nowMs])

  const habits = overview?.habits ?? []
  // Yesterday's recommendation is the fallback of the one «Совет» block (the query is shared with the «Вчера» block).
  const yesterday = useDayAnalytics(yesterdayYmd(now), analyticsOn).data
  const yesterdayAdvice = yesterday?.status === "ready" ? yesterday.analytics.recommendations[0] ?? null : null

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <DashboardHeader title={t("common.today")} />

      <div className="today-page flex-1 overflow-y-auto">
        <div className="today-sheet">
          <Masthead
            now={now}
            overview={overview}
            loading={overviewLoading}
            eventsLeft={eventsLeft}
            nextEventTime={nextEvent}
          />

          <div className="today-body">
            <div className="today-column today-column--main">
              {growthOn && <HabitChips
                habits={habits}
                loading={overviewLoading}
                onToggle={(habitId) => logToggle.mutate({ habitId, date: range.today })}
                onOpenHabits={() => setDashboardSection("habits")}
              />}

              {dayOn && <DayRows
                entries={calendarEntries}
                loading={eventsLoading}
                now={now}
                eventsLeft={eventsLeft}
                busy={updateBoardTask.isPending}
                onToggleTask={(id, completed) => updateBoardTask.mutate({ id, completed: completed ? 1 : 0 })}
                onOpenCalendar={() => setDashboardSection("calendar")}
              />}

              <RemindersPanel />

              {calendarOn && <WeekAhead items={overview?.weekAhead ?? []} now={now} onOpenCalendar={() => setDashboardSection("calendar")} />}

              {growthOn && <GoalRows goals={overview?.goals ?? []} onOpenGoals={() => setDashboardSection("goals")} />}
            </div>

            <aside className="today-column today-column--side">
              {spacesOn && <DiaryNote
                lastDiary={overview?.lastDiary ?? null}
                now={now}
                saving={entryCreate.isPending}
                onSave={saveEntry}
                onOpenEntry={openDiaryEntry}
                onOpenDiary={() => setDashboardSection("diary")}
              />}

              {analyticsOn && <YesterdayNote
                now={now}
                onOpen={(date) => {
                  setAnalyticsDate(date)
                  setDashboardSection("analytics")
                }}
              />}

              {peopleOn && <PeopleRows
                people={overview?.peopleSuggested ?? []}
                loading={overviewLoading}
                busy={peopleBusy}
                onOpenPerson={openPerson}
                onHidePerson={hidePerson}
                onLogContact={(personId) =>
                  interactionAdd.mutate({
                    personId,
                    type: "contact",
                    summary: t("hub.todayView.contactSummary"),
                    happenedAt: Date.now(),
                  })
                }
                onOpenPeople={() => setDashboardSection("people")}
              />}

              {financeOn && <MoneyNote money={overview?.money ?? null} now={now} onOpenFinance={() => setDashboardSection("finance")} />}

              <AgentsNote agents={overview?.agents ?? []} done={overview?.agentsDone ?? []} now={now} onOpen={openLocalChat} />

              <TipNote
                tips={overview?.tips ?? []}
                yesterdayAdvice={yesterdayAdvice}
                refreshing={adviceRefresh.isPending}
                onRefresh={() =>
                  adviceRefresh.mutate(undefined, {
                    onSuccess: () => toast.success(t("hub.todayView.tipRefreshed")),
                    onError: (err) => toast.error(err.message || t("hub.todayView.tipFailed")),
                  })
                }
                onAction={onTipAction}
              />
            </aside>
          </div>
        </div>
      </div>

      <ConfettiBurst burst={confettiBurst} />
    </div>
  )
}

/** Optimistic flip of one habit: done flag, today's week dot, streak and the ring. */
function applyHabitToggle(overview: TodayOverview, habitId: string): TodayOverview {
  let delta = 0
  const habits = overview.habits.map((habit) => {
    if (habit.id !== habitId) return habit
    const doneToday = !habit.doneToday
    delta = habit.dueToday ? (doneToday ? 1 : -1) : 0
    const week = habit.week.map((day, i) => (i === habit.week.length - 1 ? { ...day, done: doneToday } : day))
    const streak = Math.max(0, habit.streak + (doneToday ? 1 : -1))
    return { ...habit, doneToday, week, streak }
  })
  const habitsDone = Math.max(0, Math.min(overview.ring.habits.total, overview.ring.habits.done + delta))
  const done = Math.max(0, Math.min(overview.ring.total, overview.ring.done + delta))
  const pct = overview.ring.total > 0 ? Math.round((done / overview.ring.total) * 100) : null
  return {
    ...overview,
    habits,
    ring: { ...overview.ring, habits: { ...overview.ring.habits, done: habitsDone }, done, pct },
    recap: { ...overview.recap, habitsDone: Math.max(0, overview.recap.habitsDone + delta) },
  }
}
