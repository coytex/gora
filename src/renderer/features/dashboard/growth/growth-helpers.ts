/**
 * Pure helpers for the «Рост» page: normalising the server payload, the
 * status filter, schedule text, the masthead count, drag-target resolution
 * and list moves. No React, no tRPC — all unit-tested. Every label here is a
 * fact from the data or null; no zeros are rendered as text.
 */
import type { Translate } from "../../../../shared/i18n"
import { translate } from "../../../lib/i18n"
import { LOOSE, type GrowthData, type GrowthFilter, type GrowthGoal, type GrowthHabit } from "./growth-types"

// ── normalise ────────────────────────────────────────────────────────────

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]

export function normalizeHabit(raw: Partial<GrowthHabit> & { id: string; name: string }): GrowthHabit {
  const days = Array.isArray(raw.scheduleDays) ? raw.scheduleDays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6) : []
  return {
    id: raw.id,
    name: raw.name,
    color: raw.color ?? null,
    dueToday: !!raw.dueToday,
    doneToday: !!raw.doneToday,
    streak: Number.isFinite(raw.streak) ? Math.max(0, Number(raw.streak)) : 0,
    week: Array.isArray(raw.week) ? raw.week : [],
    month: Array.isArray(raw.month) ? raw.month.map(Boolean) : [],
    scheduleDays: days.length ? Array.from(new Set(days)).sort((a, b) => a - b) : ALL_DAYS,
    reminderTime: raw.reminderTime || null,
    paused: !!raw.paused,
    sortOrder: Number.isFinite(raw.sortOrder) ? Number(raw.sortOrder) : 0,
  }
}

export function normalizeGrowth(raw: unknown): GrowthData {
  const r = (raw ?? {}) as Partial<GrowthData>
  const goals = Array.isArray(r.goals) ? r.goals : []
  const loose = Array.isArray(r.looseHabits) ? r.looseHabits : []
  return {
    goals: goals.map((g) => ({ ...g, habits: (Array.isArray(g.habits) ? g.habits : []).map(normalizeHabit) })),
    looseHabits: loose.map(normalizeHabit),
    today: { done: Math.max(0, r.today?.done ?? 0), total: Math.max(0, r.today?.total ?? 0) },
  }
}

/** Month cells with the week as a fallback (the server may send only one). */
export function habitMonth(habit: GrowthHabit): boolean[] {
  if (habit.month.length) return habit.month
  return habit.week.map((d) => (typeof d === "boolean" ? d : !!d?.done))
}

export function allHabits(data: GrowthData): GrowthHabit[] {
  return [...data.goals.flatMap((g) => g.habits), ...data.looseHabits]
}

// ── filter ───────────────────────────────────────────────────────────────

export const filterOptions = (t: Translate = translate): Array<{ value: GrowthFilter; label: string }> =>
  (["active", "paused", "done"] as const).map((value) => ({ value, label: t(`goals.growth.filter.${value}`) }))

export function goalMatchesFilter(status: string, filter: GrowthFilter): boolean {
  if (filter === "active") return status === "active"
  if (filter === "paused") return status === "paused"
  return status === "done" || status === "cancelled"
}

export type FilteredGrowth = { goals: GrowthGoal[]; loose: GrowthHabit[] }

/**
 * Активные: active goals with their running habits, running loose habits.
 * На паузе: paused goals with all their habits, plus the paused habits of
 * other goals (the goal shown with only those) and paused loose habits.
 * Завершённые: done and cancelled goals with all their habits.
 */
export function applyFilter(data: GrowthData, filter: GrowthFilter): FilteredGrowth {
  if (filter === "done") {
    return { goals: data.goals.filter((g) => goalMatchesFilter(g.status, "done")), loose: [] }
  }
  if (filter === "active") {
    return {
      goals: data.goals.filter((g) => g.status === "active").map((g) => ({ ...g, habits: g.habits.filter((h) => !h.paused) })),
      loose: data.looseHabits.filter((h) => !h.paused),
    }
  }
  const goals: GrowthGoal[] = []
  for (const g of data.goals) {
    if (g.status === "paused") goals.push(g)
    else if (g.status === "active") {
      const paused = g.habits.filter((h) => h.paused)
      if (paused.length) goals.push({ ...g, habits: paused })
    }
  }
  return { goals, loose: data.looseHabits.filter((h) => h.paused) }
}

/** One calm line for an empty filter; null when the page should show its groups. */
export function emptyLine(filter: GrowthFilter, view: FilteredGrowth, t: Translate = translate): string | null {
  if (view.goals.length || view.loose.length) return null
  if (filter === "paused") return t("goals.growth.empty.paused")
  if (filter === "done") return t("goals.growth.empty.done")
  return t("goals.growth.empty.active")
}

// ── labels ───────────────────────────────────────────────────────────────

/** Display order Mon…Sun with JS weekday numbers. */
const WEEKDAY_ORDER: Array<{ day: number; key: string }> = [
  { day: 1, key: "mon" }, { day: 2, key: "tue" }, { day: 3, key: "wed" }, { day: 4, key: "thu" },
  { day: 5, key: "fri" }, { day: 6, key: "sat" }, { day: 0, key: "sun" },
]
export const weekdays = (t: Translate = translate): Array<{ day: number; label: string }> =>
  WEEKDAY_ORDER.map(({ day, key }) => ({ day, label: t(`goals.growth.weekday.${key}`) }))

/** "08:00" → "8:00"; anything unparsable comes back as is. */
export function formatReminder(time: string | null | undefined): string | null {
  if (!time) return null
  const m = /^(\d{1,2}):(\d{2})$/.exec(time.trim())
  if (!m) return time
  return `${Number(m[1])}:${m[2]}`
}

/**
 * Muted schedule text for a row: null for an every-day habit without a
 * reminder; «8:00» for every day with one; «будни», «выходные» or the day
 * list «пн, ср, пт», each followed by « · 8:00» when a reminder is set.
 */
export function scheduleText(days: number[], reminderTime: string | null | undefined, t: Translate = translate): string | null {
  const set = new Set(days)
  const everyDay = set.size === 0 || ALL_DAYS.every((d) => set.has(d))
  const reminder = formatReminder(reminderTime)
  let daysText: string | null = null
  if (!everyDay) {
    const workdays = [1, 2, 3, 4, 5]
    const weekend = [6, 0]
    if (set.size === 5 && workdays.every((d) => set.has(d))) daysText = t("goals.growth.schedule.weekdays")
    else if (set.size === 2 && weekend.every((d) => set.has(d))) daysText = t("goals.growth.schedule.weekend")
    else daysText = weekdays(t).filter((w) => set.has(w.day)).map((w) => w.label).join(", ")
  }
  if (daysText && reminder) return t("goals.growth.schedule.withReminder", { days: daysText, time: reminder })
  return daysText ?? reminder
}

/** «5 дней подряд» for a hover title; null when there is no streak. */
export function streakTitle(streak: number, t: Translate = translate): string | null {
  if (streak <= 0) return null
  return t("goals.growth.streak", { count: streak })
}

export type TodayMeta = { text: string; fraction: number }

/**
 * The masthead count: nothing due → null; nothing done yet → «2 на сегодня»
 * (never «0 из N»); otherwise «1 из 2 сегодня» with the line's fraction.
 */
export function todayMeta(today: { done: number; total: number }, t: Translate = translate): TodayMeta | null {
  if (today.total <= 0) return null
  if (today.done <= 0) return { text: t("goals.growth.today.none", { total: today.total }), fraction: 0 }
  const done = Math.min(today.done, today.total)
  return { text: t("goals.growth.today.some", { done, total: today.total }), fraction: done / today.total }
}

/** «3 цели · 5 привычек» — zero parts are left out; null when there is nothing. */
export function countsLine(goals: number, habits: number, t: Translate = translate): string | null {
  const parts: string[] = []
  if (goals > 0) parts.push(t("goals.growth.counts.goals", { count: goals }))
  if (habits > 0) parts.push(t("goals.growth.counts.habits", { count: habits }))
  return parts.length ? parts.join(" · ") : null
}

/** «42%» only once a goal has moved; null at zero or unknown. */
export function goalPercent(progress: number | null | undefined): string | null {
  if (progress == null || progress <= 0) return null
  return `${Math.min(100, Math.round(progress))}%`
}

// ── order & moves ────────────────────────────────────────────────────────

export type HabitGroup = { id: string; habitIds: string[] }

/** The page as ordered groups: each goal, then the loose block. */
export function habitGroups(data: GrowthData): HabitGroup[] {
  return [
    ...data.goals.map((g) => ({ id: g.id, habitIds: g.habits.map((h) => h.id) })),
    { id: LOOSE, habitIds: data.looseHabits.map((h) => h.id) },
  ]
}

export type LinkCandidate = { habit: GrowthHabit; goalId: string | null; goalTitle: string | null }

/**
 * «+ привычка» under a goal also offers existing habits: unlinked first, then
 * those of other goals (linking moves them — a habit belongs to one goal).
 */
export function linkCandidates(data: GrowthData, goalId: string, hidden?: ReadonlySet<string>): LinkCandidate[] {
  const keep = (h: GrowthHabit) => !hidden?.has(h.id)
  return [
    ...data.looseHabits.filter(keep).map((habit) => ({ habit, goalId: null, goalTitle: null })),
    ...data.goals
      .filter((g) => g.id !== goalId)
      .flatMap((g) => g.habits.filter(keep).map((habit) => ({ habit, goalId: g.id, goalTitle: g.title }))),
  ]
}

/** The muted line next to a candidate — the phone's wording. */
export function candidateDetail(c: LinkCandidate, t: Translate = translate): string {
  return c.goalTitle ? t("goals.growth.candidate.inGoal", { goal: c.goalTitle }) : t("goals.growth.candidate.noGoal")
}

/** The owner's global habit order (what `habits.reorder` expects). */
export function flattenGroups(groups: HabitGroup[]): string[] {
  return groups.flatMap((g) => g.habitIds)
}

export type DropTarget = { group: string; index: number }

export type MoveResult = { groups: HabitGroup[]; changedGroup: boolean; changedOrder: boolean }

/**
 * Take `habitId` out of wherever it is and put it into `target.group` at
 * `target.index` (an index into that group without the dragged row).
 */
export function moveHabit(groups: HabitGroup[], habitId: string, target: DropTarget): MoveResult {
  const from = groups.find((g) => g.habitIds.includes(habitId))
  if (!from || !groups.some((g) => g.id === target.group)) return { groups, changedGroup: false, changedOrder: false }
  const next = groups.map((g) => ({ id: g.id, habitIds: g.habitIds.filter((id) => id !== habitId) }))
  const dest = next.find((g) => g.id === target.group)!
  const index = Math.max(0, Math.min(target.index, dest.habitIds.length))
  dest.habitIds.splice(index, 0, habitId)
  const changedGroup = from.id !== target.group
  const changedOrder = flattenGroups(groups).join("|") !== flattenGroups(next).join("|")
  return { groups: next, changedGroup, changedOrder }
}

/** Swap `id` with its neighbour inside its own group (keyboard «Выше / Ниже»). */
export function nudgeHabit(groups: HabitGroup[], habitId: string, delta: -1 | 1): MoveResult {
  const group = groups.find((g) => g.habitIds.includes(habitId))
  if (!group) return { groups, changedGroup: false, changedOrder: false }
  const i = group.habitIds.indexOf(habitId)
  const j = i + delta
  if (j < 0 || j >= group.habitIds.length) return { groups, changedGroup: false, changedOrder: false }
  return moveHabit(groups, habitId, { group: group.id, index: j })
}

export function arrayMove<T>(list: T[], from: number, to: number): T[] {
  const next = [...list]
  const [item] = next.splice(from, 1)
  next.splice(Math.max(0, Math.min(to, next.length)), 0, item as T)
  return next
}

export type DropZone = {
  group: string
  top: number
  bottom: number
  rows: Array<{ id: string; top: number; bottom: number }>
}

/**
 * Where a pointer at `y` would drop: the zone under it (or the nearest one
 * when the pointer sits in a gap), and the index among that zone's rows,
 * ignoring the dragged row itself. A pointer above every zone lands at the
 * start of the first; below every zone at the end of the last.
 */
export function resolveDropTarget(zones: DropZone[], y: number, draggedId: string): DropTarget | null {
  if (zones.length === 0) return null
  let zone = zones.find((z) => y >= z.top && y <= z.bottom)
  if (!zone) {
    let best = Infinity
    for (const z of zones) {
      const distance = y < z.top ? z.top - y : y - z.bottom
      if (distance < best) {
        best = distance
        zone = z
      }
    }
  }
  if (!zone) return null
  const rows = zone.rows.filter((r) => r.id !== draggedId)
  let index = 0
  for (const row of rows) {
    if (y > (row.top + row.bottom) / 2) index++
  }
  return { group: zone.group, index }
}

// ── optimistic toggle ────────────────────────────────────────────────────

/** Flip one habit's today mark in the cached page: done flag, last month cell, streak, today's count. */
export function applyGrowthToggle(data: GrowthData, habitId: string): GrowthData {
  let delta = 0
  const flip = (h: GrowthHabit): GrowthHabit => {
    if (h.id !== habitId) return h
    const doneToday = !h.doneToday
    delta = h.dueToday ? (doneToday ? 1 : -1) : 0
    const month = h.month.length ? h.month.map((d, i) => (i === h.month.length - 1 ? doneToday : d)) : h.month
    const week = h.week.length
      ? h.week.map((d, i) => (i === h.week.length - 1 ? (typeof d === "boolean" ? doneToday : { ...d, done: doneToday }) : d))
      : h.week
    return { ...h, doneToday, month, week, streak: Math.max(0, h.streak + (doneToday ? 1 : -1)) }
  }
  const goals = data.goals.map((g) => ({ ...g, habits: g.habits.map(flip) }))
  const looseHabits = data.looseHabits.map(flip)
  const done = Math.max(0, Math.min(data.today.total, data.today.done + delta))
  return { goals, looseHabits, today: { ...data.today, done } }
}
