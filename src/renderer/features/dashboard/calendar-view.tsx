"use client"

import { useEffect, useMemo, useState, type DragEvent } from "react"
import { useAtom, useSetAtom } from "jotai"
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Clock,
  Copy,
  ExternalLink,
  Pencil,
  RotateCcw,
  Trash2,
} from "../../icons/gora"
import { toast } from "sonner"
import { trpc, trpcClient } from "../../lib/trpc"
import { cn } from "../../lib/utils"
import { useT, useIntlLocale } from "../../lib/i18n"
import type { Translate } from "../../../shared/i18n"
import { IconAction } from "../../components/ui/icon-action"
import { EntityContextMenu, EntityMenuButton, useDeferredDelete, type EntityAction } from "./life-actions"
import { useGuardedSetSection, useSectionOn } from "../modules/modules-state"
import {
  DashboardHeader,
  DashHeaderNewButton,
} from "./dashboard-header"
import { boardFocusAtom, calendarFocusAtom } from "./calendar-board-link"
import { CalendarEntryDialog, COLOR_PRESETS, type CalendarEditorState } from "./calendar-entry-dialog"
import { dayDelta, hasTimeOfDay, moveToDay, shiftDays } from "./board-due"

/** Monday-first week, short names from Intl (2024-01-01 is a Monday). */
function weekdayLabels(locale: string): string[] {
  const fmt = new Intl.DateTimeFormat(locale, { weekday: "short" })
  return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(2024, 0, 1 + i)))
}

const DEFAULT_COLOR = COLOR_PRESETS[0]!
const ENTRY_DRAG_TYPE = "application/x-gora-calendar-entry"
const LAST_TASK_BOARD_KEY = "gora:calendar:last-task-board"
/** Board tasks without a board colour use the muted ink; the square marker says "task". */
const TASK_FALLBACK_COLOR = "hsl(var(--muted-foreground))"

type NativeCalendarEntry = {
  kind: "event"
  sourceId: string
  id: string
  title: string
  description: string | null
  startAt: Date
  endAt: Date | null
  allDay: number
  recurrence: string | null
  color: string | null
  completed: number
  alertMinutes?: number | null
  createdAt: Date | null
  updatedAt: Date | null
}

type BoardTaskCalendarEntry = {
  kind: "boardTask"
  sourceId: string
  boardId: string
  boardTitle: string
  boardColor: string | null
  columnId: string
  columnTitle: string
  title: string
  description: string | null
  startAt: Date
  dueDate: Date
  completed: number
}

type CalendarEntry = NativeCalendarEntry | BoardTaskCalendarEntry

type BoardOption = { id: string; title: string; color?: string | null; archivedAt?: unknown }

function toDate(value: Date | string | number | null | undefined): Date | null {
  if (value == null) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

function endOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999)
}

function startOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1)
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

function isSameMonth(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()
}

function pad2(n: number): string {
  return String(n).padStart(2, "0")
}

function formatTime(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function toLocalInputValue(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function parseLocalInputValue(value: string): number | null {
  if (!value) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d.getTime()
}

function formatDuration(t: Translate, start: Date, end: Date | null, allDay: boolean): string {
  if (allDay) return t("calendarBoards.calendar.allDay")
  if (!end) return ""
  const mins = Math.max(0, Math.round((end.getTime() - start.getTime()) / 60000))
  if (mins < 60) return t("calendarBoards.calendar.durationMin", { min: mins })
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return m ? t("calendarBoards.calendar.durationHourMin", { h, m }) : t("calendarBoards.calendar.durationHour", { h })
}

function monthLabel(d: Date, locale: string): string {
  const label = d.toLocaleDateString(locale, { month: "long", year: "numeric" }).replace(/\s*г\.$/, "") // i18n-ignore: strips the Russian year suffix from Intl output
  return label.charAt(0).toUpperCase() + label.slice(1)
}

function dayHeading(d: Date, locale: string): string {
  const label = d.toLocaleDateString(locale, { weekday: "long", month: "long", day: "numeric" })
  return label.charAt(0).toUpperCase() + label.slice(1)
}

function buildMonthGrid(viewMonth: Date): Date[] {
  const first = startOfMonth(viewMonth)
  const gridStart = new Date(first)
  gridStart.setDate(first.getDate() - ((first.getDay() + 6) % 7))

  const days: Date[] = []
  for (let i = 0; i < 42; i++) {
    const day = new Date(gridStart)
    day.setDate(gridStart.getDate() + i)
    days.push(startOfDay(day))
  }
  return days
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

function entryKey(entry: CalendarEntry): string {
  return `${entry.kind}:${entry.sourceId}`
}

function entryColor(entry: CalendarEntry): string {
  return entry.kind === "boardTask"
    ? entry.boardColor || TASK_FALLBACK_COLOR
    : entry.color || DEFAULT_COLOR
}

/** Time shown before the title, or null for all-day events and tasks without a time. */
function entryClock(entry: CalendarEntry): string | null {
  if (entry.kind === "boardTask") return hasTimeOfDay(entry.dueDate) ? formatTime(entry.dueDate) : null
  return entry.allDay === 1 ? null : formatTime(entry.startAt)
}

function readLastTaskBoard(): string | null {
  try {
    return window.localStorage.getItem(LAST_TASK_BOARD_KEY)
  } catch {
    return null
  }
}

function writeLastTaskBoard(boardId: string) {
  try {
    window.localStorage.setItem(LAST_TASK_BOARD_KEY, boardId)
  } catch {
    // Storage can be unavailable; the first board is a fine default.
  }
}

function emptyEditor(day: Date, boardId: string): CalendarEditorState {
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9, 0)
  const end = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 10, 0)
  return {
    kind: "event",
    mode: "create",
    title: "",
    description: "",
    startLocal: toLocalInputValue(start),
    endLocal: toLocalInputValue(end),
    allDay: false,
    color: DEFAULT_COLOR,
    alert: "none",
    boardId,
    columnId: "",
    completed: false,
  }
}

function editorFromEvent(event: NativeCalendarEntry): CalendarEditorState {
  const start = toDate(event.startAt) ?? new Date()
  const end = toDate(event.endAt) ?? new Date(start.getTime() + 60 * 60 * 1000)
  return {
    kind: "event",
    mode: "edit",
    id: event.id,
    title: event.title,
    description: event.description ?? "",
    startLocal: toLocalInputValue(start),
    endLocal: toLocalInputValue(end),
    allDay: event.allDay === 1,
    color: event.color || DEFAULT_COLOR,
    alert: event.alertMinutes == null ? "none" : String(event.alertMinutes),
    boardId: "",
    columnId: "",
    completed: event.completed === 1,
  }
}

function editorFromTask(task: BoardTaskCalendarEntry): CalendarEditorState {
  const due = task.dueDate
  const timed = hasTimeOfDay(due)
  return {
    kind: "task",
    mode: "edit",
    id: task.sourceId,
    title: task.title,
    description: task.description ?? "",
    startLocal: toLocalInputValue(timed ? due : new Date(due.getFullYear(), due.getMonth(), due.getDate(), 9, 0)),
    endLocal: "",
    allDay: !timed,
    color: DEFAULT_COLOR,
    alert: "none",
    boardId: task.boardId,
    columnId: task.columnId,
    completed: task.completed === 1,
  }
}

export function CalendarView() {
  const t = useT()
  const locale = useIntlLocale()
  const weekdays = useMemo(() => weekdayLabels(locale), [locale])
  const utils = trpc.useUtils()
  const setDashboardSection = useGuardedSetSection()
  const boardsOn = useSectionOn("boards")
  const setBoardFocus = useSetAtom(boardFocusAtom)
  const [calendarFocus, setCalendarFocus] = useAtom(calendarFocusAtom)
  const today = useMemo(() => startOfDay(new Date()), [])

  const [viewMonth, setViewMonth] = useState(() => startOfMonth(new Date()))
  const [selectedDay, setSelectedDay] = useState(() => startOfDay(new Date()))
  const [editor, setEditor] = useState<CalendarEditorState | null>(null)
  /** Column of the task being edited, to tell a column change from a plain edit. */
  const [editorOriginalColumn, setEditorOriginalColumn] = useState<string | null>(null)
  const [draggingKey, setDraggingKey] = useState<string | null>(null)
  const [dropDayKey, setDropDayKey] = useState<string | null>(null)

  // «Показать в календаре» on a board card lands here.
  useEffect(() => {
    if (!calendarFocus) return
    const day = startOfDay(new Date(calendarFocus.day))
    setSelectedDay(day)
    setViewMonth(startOfMonth(day))
    setCalendarFocus(null)
  }, [calendarFocus, setCalendarFocus])

  const gridDays = useMemo(() => buildMonthGrid(viewMonth), [viewMonth])
  // Query the whole visible 6-week grid (incl. leading/trailing days of the
  // adjacent months), not just the view month.
  const rangeStart = useMemo(() => gridDays[0]!.getTime(), [gridDays])
  const rangeEnd = useMemo(
    () => endOfDay(gridDays[gridDays.length - 1]!).getTime(),
    [gridDays],
  )

  const { hiddenIds, remove } = useDeferredDelete("calendar-events")
  const { data: rawEntries = [], isLoading } = trpc.calendar.entriesList.useQuery({
    from: rangeStart,
    to: rangeEnd,
  })

  // Board edits from any window (or a CRM sync) move tasks in and out of the calendar.
  useEffect(() => {
    return window.desktopApi?.onBoardsChanged?.(() => {
      void utils.calendar.entriesList.invalidate()
    })
  }, [utils])

  const { data: allBoards = [] } = trpc.boards.list.useQuery()
  const taskBoards = useMemo(
    () => (allBoards as BoardOption[]).filter((board) => !board.archivedAt),
    [allBoards],
  )
  const editorBoardId = editor?.kind === "task" ? editor.boardId : ""
  const { data: editorColumns = [], isLoading: editorColumnsLoading } = trpc.boards.columnsList.useQuery(
    { boardId: editorBoardId },
    { enabled: Boolean(editorBoardId) },
  )

  // A new task lands in the board's first column unless the owner picks another.
  useEffect(() => {
    if (!editor || editor.kind !== "task" || editor.columnId || editorColumnsLoading) return
    const first = (editorColumns as Array<{ id: string }>)[0]
    if (first) setEditor({ ...editor, columnId: first.id })
  }, [editor, editorColumns, editorColumnsLoading])

  const entries = useMemo((): CalendarEntry[] => {
    return rawEntries.filter((entry) => entry.kind !== "event" || !hiddenIds.has(entry.sourceId)).map((entry) => {
      if (entry.kind === "boardTask") {
        const dueDate = toDate(entry.dueDate) ?? new Date(0)
        return { ...entry, startAt: dueDate, dueDate }
      }
      return {
        ...entry,
        startAt: toDate(entry.startAt) ?? new Date(0),
        endAt: toDate(entry.endAt),
        createdAt: toDate(entry.createdAt),
        updatedAt: toDate(entry.updatedAt),
      }
    })
  }, [rawEntries, hiddenIds])

  function invalidateEntries() {
    void utils.calendar.entriesList.invalidate()
    void utils.calendar.eventsList.invalidate()
  }

  function invalidateBoards() {
    void utils.calendar.entriesList.invalidate()
    void utils.boards.tasksList.invalidate()
    void utils.boards.summary.invalidate()
  }

  const createEvent = trpc.calendar.eventsCreate.useMutation({
    onSuccess: () => {
      invalidateEntries()
      toast.success(t("calendarBoards.calendar.eventAdded"))
    },
    onError: (err) => {
      toast.error(err.message || t("calendarBoards.calendar.eventAddFailed"))
    },
  })

  const updateEvent = trpc.calendar.eventsUpdate.useMutation({
    onSuccess: invalidateEntries,
    onError: (err) => {
      invalidateEntries()
      toast.error(err.message || t("calendarBoards.calendar.eventSaveFailed"))
    },
  })

  const createBoardTask = trpc.boards.tasksCreate.useMutation({
    onSuccess: invalidateBoards,
    onError: (err) => {
      toast.error(err.message || t("calendarBoards.calendar.taskAddFailed"))
    },
  })

  const updateBoardTask = trpc.boards.tasksUpdate.useMutation({
    onSuccess: invalidateBoards,
    onError: (err) => {
      invalidateBoards()
      toast.error(err.message || t("calendarBoards.calendar.taskUpdateFailed"))
    },
  })

  const moveBoardTask = trpc.boards.tasksMove.useMutation({
    onSuccess: invalidateBoards,
    onError: (err) => {
      toast.error(err.message || t("calendarBoards.calendar.taskMoveFailed"))
    },
  })

  const eventsByDayKey = useMemo(() => {
    const map = new Map<string, CalendarEntry[]>()
    for (const event of entries) {
      const key = dayKey(event.startAt)
      const list = map.get(key) ?? []
      list.push(event)
      map.set(key, list)
    }
    return map
  }, [entries])

  const selectedEvents = useMemo(
    () => eventsByDayKey.get(dayKey(selectedDay)) ?? [],
    [eventsByDayKey, selectedDay],
  )

  const isBusy =
    createEvent.isPending ||
    updateEvent.isPending ||
    createBoardTask.isPending ||
    updateBoardTask.isPending ||
    moveBoardTask.isPending

  function goPrevMonth() {
    setViewMonth(
      new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1),
    )
  }

  function goNextMonth() {
    setViewMonth(
      new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 1),
    )
  }

  function goToday() {
    const now = startOfDay(new Date())
    setViewMonth(startOfMonth(now))
    setSelectedDay(now)
  }

  function selectDay(day: Date) {
    setSelectedDay(startOfDay(day))
    if (!isSameMonth(day, viewMonth)) {
      setViewMonth(startOfMonth(day))
    }
  }

  function defaultTaskBoardId(): string {
    const last = readLastTaskBoard()
    if (last && taskBoards.some((board) => board.id === last)) return last
    return taskBoards[0]?.id ?? ""
  }

  function openCreate() {
    setEditorOriginalColumn(null)
    setEditor(emptyEditor(selectedDay, defaultTaskBoardId()))
  }

  function openEdit(entry: CalendarEntry) {
    if (entry.kind === "boardTask") {
      setEditorOriginalColumn(entry.columnId)
      setEditor(editorFromTask(entry))
      return
    }
    setEditorOriginalColumn(null)
    setEditor(editorFromEvent(entry))
  }

  function closeEditor() {
    setEditor(null)
    setEditorOriginalColumn(null)
  }

  function openOnBoard(task: { boardId: string; sourceId?: string }) {
    setBoardFocus({ boardId: task.boardId, taskId: task.sourceId })
    setDashboardSection("boards")
  }

  function handleToggleCompleted(event: CalendarEntry) {
    if (event.kind === "boardTask") {
      updateBoardTask.mutate({
        id: event.sourceId,
        completed: event.completed === 1 ? 0 : 1,
      })
      return
    }
    updateEvent.mutate({ id: event.id, completed: event.completed !== 1 })
  }

  /** Optimistically move an entry to `day` in the cached month, then persist it. */
  function moveEntryToDay(entry: CalendarEntry, day: Date, options: { select?: boolean } = {}) {
    const delta = dayDelta(entry.startAt, day)
    if (delta === 0) return
    const queryKey = { from: rangeStart, to: rangeEnd }
    const nextStart = entry.kind === "boardTask" ? moveToDay(entry.dueDate, day) : shiftDays(entry.startAt, delta)
    const nextEnd = entry.kind === "event" && entry.endAt ? shiftDays(entry.endAt, delta) : null
    utils.calendar.entriesList.setData(queryKey, (old) => old?.map((item) => {
      if (item.kind !== entry.kind || item.sourceId !== entry.sourceId) return item
      return item.kind === "boardTask"
        ? { ...item, startAt: nextStart, dueDate: nextStart }
        : { ...item, startAt: nextStart, endAt: nextEnd }
    }))
    if (options.select !== false) selectDay(day)
    if (entry.kind === "boardTask") {
      updateBoardTask.mutate({ id: entry.sourceId, dueDate: nextStart.getTime() })
    } else {
      updateEvent.mutate({ id: entry.id, startAt: nextStart.getTime(), endAt: nextEnd ? nextEnd.getTime() : null })
    }
  }

  function handleEntryDragStart(event: DragEvent, entry: CalendarEntry) {
    event.stopPropagation()
    event.dataTransfer.setData(ENTRY_DRAG_TYPE, entryKey(entry))
    event.dataTransfer.effectAllowed = "move"
    setDraggingKey(entryKey(entry))
  }

  function handleDayDragOver(event: DragEvent, day: Date) {
    if (!event.dataTransfer.types.includes(ENTRY_DRAG_TYPE)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "move"
    const key = dayKey(day)
    if (dropDayKey !== key) setDropDayKey(key)
  }

  function handleDayDrop(event: DragEvent, day: Date) {
    const key = event.dataTransfer.getData(ENTRY_DRAG_TYPE)
    setDropDayKey(null)
    setDraggingKey(null)
    if (!key) return
    event.preventDefault()
    const entry = entries.find((item) => entryKey(item) === key)
    if (entry) moveEntryToDay(entry, day)
  }

  function saveTask(state: CalendarEditorState, title: string) {
    const picked = parseLocalInputValue(state.startLocal)
    if (picked == null) {
      toast.error(t("calendarBoards.calendar.taskDueRequired"))
      return
    }
    const dueDate = state.allDay ? startOfDay(new Date(picked)).getTime() : picked
    const description = state.description.trim()
    if (state.mode === "create") {
      if (!state.boardId || !state.columnId) {
        toast.error(t("calendarBoards.calendar.pickBoardColumn"))
        return
      }
      const board = taskBoards.find((item) => item.id === state.boardId)
      createBoardTask.mutate(
        { boardId: state.boardId, columnId: state.columnId, title, description: description || undefined, dueDate },
        {
          onSuccess: () => {
            writeLastTaskBoard(state.boardId)
            closeEditor()
            toast.success(board ? t("calendarBoards.calendar.taskAddedToBoard", { board: board.title }) : t("calendarBoards.calendar.taskAdded"))
          },
        },
      )
      return
    }
    if (!state.id) return
    const id = state.id
    const columnChanged = Boolean(state.columnId) && state.columnId !== editorOriginalColumn
    updateBoardTask.mutate(
      { id, title, description: description || null, dueDate, completed: state.completed ? 1 : 0 },
      {
        onSuccess: () => {
          if (columnChanged) {
            // An oversized position means "append to the column".
            moveBoardTask.mutate({ id, columnId: state.columnId, position: Number.MAX_SAFE_INTEGER }, { onSuccess: closeEditor })
          } else {
            closeEditor()
          }
        },
      },
    )
  }

  function handleSaveEditor() {
    if (!editor || isBusy) return
    const title = editor.title.trim()
    if (!title) {
      toast.error(editor.kind === "task" ? t("calendarBoards.calendar.taskTitleRequired") : t("calendarBoards.calendar.eventTitleRequired"))
      return
    }
    if (editor.kind === "task") {
      saveTask(editor, title)
      return
    }

    const startAt = parseLocalInputValue(editor.startLocal)
    if (startAt == null) {
      toast.error(t("calendarBoards.calendar.invalidStart"))
      return
    }

    let endAt: number | null = null
    if (editor.endLocal) {
      endAt = parseLocalInputValue(editor.endLocal)
      if (endAt == null) {
        toast.error(t("calendarBoards.calendar.invalidEnd"))
        return
      }
      if (!editor.allDay && endAt < startAt) {
        toast.error(t("calendarBoards.calendar.endBeforeStart"))
        return
      }
    }

    const alertMinutes = editor.alert === "none" ? null : Number(editor.alert)
    const description = editor.description.trim()
    const range = editor.allDay
      ? {
        startAt: startOfDay(new Date(startAt)).getTime(),
        // An all-day event ends at the end of its last day (at least its first).
        endAt: endOfDay(new Date(Math.max(startAt, endAt ?? startAt))).getTime(),
      }
      : { startAt, endAt }

    if (editor.mode === "edit" && editor.id) {
      updateEvent.mutate(
        {
          id: editor.id,
          title,
          description: description || null,
          startAt: range.startAt,
          endAt: range.endAt,
          allDay: editor.allDay,
          color: editor.color,
          alertMinutes,
        },
        { onSuccess: closeEditor },
      )
    } else {
      createEvent.mutate(
        {
          title,
          description: description || undefined,
          startAt: range.startAt,
          endAt: range.endAt ?? undefined,
          allDay: editor.allDay,
          color: editor.color,
          alertMinutes,
        },
        { onSuccess: closeEditor },
      )
    }
  }

  function refreshEvents() {
    void utils.calendar.entriesList.invalidate()
    void utils.calendar.eventsList.invalidate()
    void utils.reminders.upcoming.invalidate()
  }

  /** Deferred delete: hidden now, deleted when the undo toast expires. */
  function handleDeleteEvent(id: string, title: string) {
    void remove({ id, label: t("calendarBoards.calendar.eventLabel", { title }), run: () => trpcClient.calendar.eventsDelete.mutate({ id }), onDone: refreshEvents })
  }

  function handleDeleteFromEditor() {
    if (!editor?.id || editor.kind !== "event") return
    handleDeleteEvent(editor.id, editor.title || t("calendarBoards.calendar.untitled"))
    closeEditor()
  }

  function handleDuplicate(event: NativeCalendarEntry) {
    createEvent.mutate({
      title: event.title,
      description: event.description ?? undefined,
      startAt: event.startAt.getTime(),
      endAt: event.endAt ? event.endAt.getTime() : undefined,
      allDay: event.allDay === 1,
      color: event.color ?? undefined,
      alertMinutes: event.alertMinutes ?? null,
    })
  }

  function handleShiftTomorrow(entry: CalendarEntry) {
    const target = shiftDays(startOfDay(entry.startAt), 1)
    moveEntryToDay(entry, target, { select: false })
    toast.success(entry.kind === "boardTask" ? t("calendarBoards.calendar.dueShiftedTomorrow") : t("calendarBoards.calendar.eventShiftedTomorrow"))
  }

  function entryActions(event: CalendarEntry): EntityAction[] {
    const done = event.completed === 1
    const toggle: EntityAction = {
      id: "toggle",
      label: done ? t("calendarBoards.calendar.reopen") : event.kind === "boardTask" ? t("calendarBoards.calendar.markDoneTask") : t("calendarBoards.calendar.markDoneEvent"),
      icon: done ? <RotateCcw className="size-4" /> : <Check className="size-4" />,
      onSelect: () => handleToggleCompleted(event),
    }
    const tomorrow: EntityAction = { id: "tomorrow", label: t("calendarBoards.calendar.shiftTomorrow"), icon: <ArrowRight className="size-4" />, onSelect: () => handleShiftTomorrow(event) }
    if (event.kind === "boardTask") {
      return [
        { id: "edit", label: t("calendarBoards.calendar.edit"), icon: <Pencil className="size-4" />, onSelect: () => openEdit(event) },
        ...(boardsOn ? [{ id: "open", label: t("calendarBoards.calendar.openOnBoard"), icon: <ExternalLink className="size-4" />, onSelect: () => openOnBoard(event) }] : []),
        toggle,
        { ...tomorrow, separator: true },
      ]
    }
    return [
      { id: "edit", label: t("calendarBoards.calendar.edit"), icon: <Pencil className="size-4" />, onSelect: () => openEdit(event) },
      toggle,
      { id: "duplicate", label: t("calendarBoards.calendar.duplicate"), icon: <Copy className="size-4" />, separator: true, onSelect: () => handleDuplicate(event) },
      tomorrow,
      { id: "delete", label: t("common.delete"), icon: <Trash2 className="size-4" />, destructive: true, separator: true, onSelect: () => handleDeleteEvent(event.id, event.title) },
    ]
  }

  const selectedTaskCount = selectedEvents.filter((entry) => entry.kind === "boardTask").length
  const selectedEventCount = selectedEvents.length - selectedTaskCount
  const selectedSummary = [
    selectedEventCount > 0 ? t("calendarBoards.calendar.eventCount", { count: selectedEventCount }) : null,
    selectedTaskCount > 0 ? t("calendarBoards.calendar.taskCount", { count: selectedTaskCount }) : null,
  ].filter(Boolean).join(" · ")

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      <DashboardHeader
        title={monthLabel(viewMonth, locale)}
        className="[&_.dash-header-title]:-ml-1 [&_.dash-header-title]:font-serif [&_.dash-header-title]:text-title [&_.dash-header-title]:font-medium [&_.dash-header-title]:tabular-nums"
        leading={
          // Arrows come first, so they stay put while the month name changes width
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              className="inline-flex size-7 items-center justify-center rounded-sm p-0 text-ink-secondary transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
              onClick={goPrevMonth}
              title={t("calendarBoards.calendar.prevMonth")}
              aria-label={t("calendarBoards.calendar.prevMonth")}
            >
              <ChevronLeft className="size-4" />
            </button>
            <IconAction label={t("common.today")} className="text-ink-secondary" onClick={goToday}>
              <CircleDot />
            </IconAction>
            <button
              type="button"
              className="inline-flex size-7 items-center justify-center rounded-sm p-0 text-ink-secondary transition-colors hover:bg-foreground/[0.05] hover:text-foreground"
              onClick={goNextMonth}
              title={t("calendarBoards.calendar.nextMonth")}
              aria-label={t("calendarBoards.calendar.nextMonth")}
            >
              <ChevronRight className="size-4" />
            </button>
          </div>
        }
        actions={
          <>
            <DashHeaderNewButton onClick={openCreate} />
          </>
        }
      />

      <div className="gora-cal-body flex min-h-0 flex-1">
        <div className="gora-cal-month flex min-w-0 flex-1 flex-col p-4">
          {/* The weekday rule is the top line of the sheet, so the grid has no top border of its own */}
          <div className="grid grid-cols-7 border-b border-hairline pb-2">
            {weekdays.map((day) => (
              <div key={day} className="px-2 text-meta text-muted-foreground">
                <span className="inline-block w-6 text-center">{day}</span>
              </div>
            ))}
          </div>

          <div className="grid min-h-0 flex-1 grid-cols-7 grid-rows-6 gap-0 border-l border-hairline">
            {gridDays.map((day) => {
              const key = dayKey(day)
              const dayEvents = eventsByDayKey.get(key) ?? []
              const visible = dayEvents.slice(0, 3)
              const overflow = dayEvents.length - visible.length
              const inMonth = isSameMonth(day, viewMonth)
              const isToday = isSameDay(day, today)
              const isSelected = isSameDay(day, selectedDay)
              const isDropTarget = dropDayKey === key

              return (
                // A div, not a button: entries inside are draggable, and a button swallows drags.
                <div
                  key={day.toISOString()}
                  role="button"
                  tabIndex={0}
                  onClick={() => selectDay(day)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault()
                      selectDay(day)
                    }
                  }}
                  onDoubleClick={() => {
                    selectDay(day)
                    setEditorOriginalColumn(null)
                    setEditor(emptyEditor(day, defaultTaskBoardId()))
                  }}
                  onDragOver={(event) => handleDayDragOver(event, day)}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null) && dropDayKey === key) setDropDayKey(null)
                  }}
                  onDrop={(event) => handleDayDrop(event, day)}
                  aria-current={isToday ? "date" : undefined}
                  aria-label={dayHeading(day, locale)}
                  className={cn(
                    "flex min-h-0 cursor-default flex-col gap-1 overflow-hidden rounded-none border-b border-r border-hairline px-2 py-2 text-left transition-colors focus-visible:outline-offset-[-2px]",
                    isDropTarget
                      ? "bg-primary/[0.07] shadow-[inset_0_0_0_1px_hsl(var(--primary)/0.45)]"
                      : isSelected ? "bg-foreground/[0.05]" : "hover:bg-foreground/[0.03]",
                  )}
                >
                  <span
                    className={cn(
                      "inline-flex size-6 shrink-0 items-center justify-center text-body tabular-nums",
                      isToday
                        ? "rounded-full bg-primary font-medium text-primary-foreground"
                        : isSelected && inMonth
                          ? "font-medium text-foreground"
                          : inMonth
                            ? "text-ink-secondary"
                            : "text-muted-foreground",
                    )}
                  >
                    {day.getDate()}
                  </span>

                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    {visible.map((event) => {
                      const isBoardTask = event.kind === "boardTask"
                      const clock = entryClock(event)
                      return (
                        <div
                          key={entryKey(event)}
                          draggable
                          onDragStart={(dragEvent) => handleEntryDragStart(dragEvent, event)}
                          onDragEnd={() => {
                            setDraggingKey(null)
                            setDropDayKey(null)
                          }}
                          className={cn(
                            "flex h-5 shrink-0 cursor-grab items-center gap-1.5 rounded-sm px-1.5 text-meta hover:bg-foreground/[0.05] active:cursor-grabbing",
                            draggingKey === entryKey(event) && "opacity-40",
                            event.completed === 1
                              ? "text-muted-foreground line-through"
                              : "text-foreground",
                          )}
                          title={isBoardTask ? `${event.title} — ${event.boardTitle} · ${event.columnTitle}` : event.title}
                        >
                          <span
                            className={cn("size-2 shrink-0", isBoardTask ? "rounded-[2px]" : "rounded-full")}
                            style={{ backgroundColor: entryColor(event) }}
                          />
                          {clock && <span className="shrink-0 tabular-nums text-muted-foreground">{clock}</span>}
                          <span className="min-w-0 truncate">{event.title}</span>
                        </div>
                      )
                    })}
                    {overflow > 0 && (
                      <div className="h-5 shrink-0 px-1.5 text-meta leading-5 text-muted-foreground">
                        {t("calendarBoards.calendar.more", { count: overflow })}
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        <aside className="gora-cal-day flex w-80 shrink-0 flex-col border-l border-hairline">
          <div className="px-4 pt-4">
            <div className="text-body font-medium">{dayHeading(selectedDay, locale)}</div>
            {!isLoading && selectedSummary && (
              <div className="mt-1 text-meta tabular-nums text-muted-foreground">{selectedSummary}</div>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto py-2">
            {isLoading && (
              <div className="space-y-1 px-4 py-1" aria-busy="true">
                <div className="h-9 rounded-md bg-foreground/[0.04]" />
                <div className="h-9 rounded-md bg-foreground/[0.04]" />
              </div>
            )}

            {!isLoading && selectedEvents.length === 0 && (
              <div className="px-4 py-3 text-caption text-muted-foreground">
                {t("calendarBoards.calendar.nothingPlanned")}
              </div>
            )}

            <ul className="space-y-1 px-4">
              {selectedEvents.map((event) => {
                const start = event.startAt
                const isBoardTask = event.kind === "boardTask"
                const color = entryColor(event)
                const clock = entryClock(event)
                const duration = isBoardTask ? "" : formatDuration(t, start, event.endAt, event.allDay === 1)
                const done = event.completed === 1

                const actions = entryActions(event)
                return (
                  <EntityContextMenu key={entryKey(event)} actions={actions}>
                  <li
                    draggable
                    onDragStart={(dragEvent) => handleEntryDragStart(dragEvent, event)}
                    onDragEnd={() => {
                      setDraggingKey(null)
                      setDropDayKey(null)
                    }}
                    className={cn(
                      "group -mx-2 rounded-md px-2 py-2 transition-colors hover:bg-foreground/[0.03]",
                      draggingKey === entryKey(event) && "opacity-40",
                    )}
                  >
                    <div className="flex items-start gap-2">
                      <button
                        type="button"
                        onClick={() => handleToggleCompleted(event)}
                        className={cn(
                          "mt-0.5 flex size-4 shrink-0 items-center justify-center border transition-colors",
                          isBoardTask ? "rounded-[4px]" : "rounded-full",
                          done ? "border-transparent" : "border-border hover:border-foreground/40",
                        )}
                        style={done ? { backgroundColor: color } : undefined}
                        aria-label={done ? t("calendarBoards.calendar.reopen") : isBoardTask ? t("calendarBoards.calendar.markDoneTask") : t("calendarBoards.calendar.markDoneEvent")}
                      >
                        {done && (isBoardTask
                          ? <Check className="size-3 text-background" strokeWidth={3} />
                          : <span className="size-2 rounded-full bg-background" />)}
                      </button>

                      <button
                        type="button"
                        onClick={() => openEdit(event)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div
                          className={cn(
                            "truncate text-body font-medium",
                            done && "line-through text-muted-foreground",
                          )}
                        >
                          <span
                            className={cn("mr-2 inline-block size-2 align-middle", isBoardTask ? "rounded-[2px]" : "rounded-full")}
                            style={{ backgroundColor: color }}
                          />
                          {event.title}
                        </div>
                        <div className="mt-1 flex min-w-0 items-center gap-2 text-meta text-muted-foreground">
                          {clock && <Clock className="size-4 shrink-0" />}
                          {isBoardTask ? (
                            <span className="min-w-0 truncate">
                              {clock ? <span className="tabular-nums">{clock} · </span> : null}
                              {event.boardTitle} · {event.columnTitle}
                            </span>
                          ) : event.allDay === 1 ? (
                            <span>{t("calendarBoards.calendar.allDay")}</span>
                          ) : (
                            <span className="tabular-nums">
                              {formatTime(start)}
                              {duration ? ` · ${duration}` : ""}
                            </span>
                          )}
                        </div>
                        {event.description && (
                          <div className="mt-1 line-clamp-2 text-meta text-muted-foreground">
                            {event.description}
                          </div>
                        )}
                      </button>

                      <EntityMenuButton actions={actions} className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 data-[state=open]:opacity-100" />
                    </div>
                  </li>
                  </EntityContextMenu>
                )
              })}
            </ul>
          </div>
        </aside>
      </div>

      {editor && (
        <CalendarEntryDialog
          state={editor}
          onChange={setEditor}
          onClose={closeEditor}
          onSave={handleSaveEditor}
          onDelete={editor.mode === "edit" && editor.kind === "event" ? handleDeleteFromEditor : undefined}
          onOpenBoard={boardsOn && editor.mode === "edit" && editor.kind === "task" && editor.id
            ? () => {
              const target = { boardId: editor.boardId, sourceId: editor.id }
              closeEditor()
              openOnBoard(target)
            }
            : undefined}
          onCreateBoard={boardsOn ? () => {
            closeEditor()
            setDashboardSection("boards")
          } : undefined}
          boards={taskBoards}
          columns={editorBoardId ? (editorColumns as Array<{ id: string; title: string }>) : []}
          columnsLoading={editorColumnsLoading && Boolean(editorBoardId)}
          busy={isBusy}
        />
      )}
    </div>
  )
}
