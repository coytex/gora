/**
 * Pure helpers for the Goals section: labels, filters, sorting,
 * reorder merging, timeline labels. No React, no tRPC — unit-tested.
 * Labels come from the «goals» language pack; `t` defaults to the current language.
 */
import type { Translate } from "../../../../shared/i18n"
import { currentIntlLocale, translate } from "../../../lib/i18n"

export type GoalStatus = "active" | "paused" | "done" | "cancelled"
export type GoalProgressMode = "value" | "manual" | "steps" | "habits"
export type GoalFilter = "active" | "paused" | "done" | "all"
export type GoalSort = "manual" | "deadline" | "progress" | "recent"

/** The app primary (#0034FF): the default goal colour. */
export const GOAL_ACCENT = "#0034ff"

/** The violet that goals were saved with before the default became the app accent. */
const LEGACY_GOAL_ACCENT = "#8b5cf6"

/** Colour to draw a goal with: no colour and the old violet default both resolve to the app accent. */
export function goalColor(color: string | null | undefined): string {
  const c = color?.trim().toLowerCase()
  return !c || c === LEGACY_GOAL_ACCENT ? GOAL_ACCENT : color!.trim()
}

export const GOAL_STATUSES: readonly GoalStatus[] = ["active", "paused", "done", "cancelled"]
export const isGoalStatus = (s: string): s is GoalStatus => (GOAL_STATUSES as readonly string[]).includes(s)

export const DAY_MS = 86_400_000

/** Russian plural: pluralRu(3, ["день", "дня", "дней"]) → "дня" */
export function pluralRu(n: number, forms: [string, string, string]): string {
  const abs = Math.abs(n) % 100
  const last = abs % 10
  if (abs > 10 && abs < 20) return forms[2]
  if (last > 1 && last < 5) return forms[1]
  if (last === 1) return forms[0]
  return forms[2]
}

export function formatCount(n: number, forms: [string, string, string]): string {
  return `${n} ${pluralRu(n, forms)}`
}

export function toDate(value: Date | string | number | null | undefined): Date | null {
  if (value == null) return null
  const d = value instanceof Date ? value : new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}

/** Whole days from today's midnight to the deadline's midnight. */
export function daysUntil(deadline: Date | string | number | null | undefined, now = new Date()): number | null {
  const d = toDate(deadline)
  if (!d) return null
  const a = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  return Math.round((a - b) / DAY_MS)
}

export type DeadlineTone = "overdue" | "urgent" | "soon" | "normal"

export type DeadlineLabel = { text: string; tone: DeadlineTone }

/** «осталось 12 дней» · «завтра» · «сегодня» · «просрочено на 3 дня» */
export function deadlineLabel(daysLeft: number | null, status?: GoalStatus, t: Translate = translate): DeadlineLabel | null {
  if (daysLeft == null) return null
  if (status === "done") return { text: t("goals.helpers.deadline.reached"), tone: "normal" }
  // A passed deadline is a calm prompt, not an alarm.
  if (daysLeft < 0) return { text: t("goals.helpers.deadline.overdue"), tone: "overdue" }
  if (daysLeft === 0) return { text: t("goals.helpers.deadline.today"), tone: "urgent" }
  if (daysLeft === 1) return { text: t("goals.helpers.deadline.tomorrow"), tone: "urgent" }
  if (daysLeft <= 7) return { text: t("goals.helpers.deadline.daysLeft", { count: daysLeft }), tone: "soon" }
  if (daysLeft >= 60) {
    const months = Math.round(daysLeft / 30)
    return { text: t("goals.helpers.deadline.monthsLeft", { count: months }), tone: "normal" }
  }
  return { text: t("goals.helpers.deadline.daysLeft", { count: daysLeft }), tone: "normal" }
}

const MONTH_KEYS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"] as const

/** «31 окт» / «31 окт 2027» */
export function formatShortDate(value: Date | string | number | null | undefined, now = new Date(), t: Translate = translate): string | null {
  const d = toDate(value)
  if (!d) return null
  const params = { day: String(d.getDate()), month: t(`goals.helpers.month.${MONTH_KEYS[d.getMonth()]}`), year: String(d.getFullYear()) }
  return t(d.getFullYear() === now.getFullYear() ? "goals.helpers.shortDate.thisYear" : "goals.helpers.shortDate.otherYear", params)
}

/** «только что» · «5 мин назад» · «2 ч назад» · «вчера» · «3 дн назад» · «31 окт» */
export function relativeTime(value: Date | string | number | null | undefined, now = new Date(), t: Translate = translate): string {
  const d = toDate(value)
  if (!d) return ""
  const diff = now.getTime() - d.getTime()
  const min = Math.round(diff / 60_000)
  if (min < 1) return t("goals.helpers.relative.justNow")
  if (min < 60) return t("goals.helpers.relative.minutesAgo", { count: min })
  const hours = Math.round(min / 60)
  if (hours < 24 && daysUntil(d, now) === 0) return t("goals.helpers.relative.hoursAgo", { count: hours })
  const days = -(daysUntil(d, now) ?? 0)
  if (days === 1) return t("goals.helpers.relative.yesterday")
  if (days < 7) return t("goals.helpers.relative.daysAgo", { count: days })
  return formatShortDate(d, now, t) ?? ""
}

export const statusLabel = (status: GoalStatus, t: Translate = translate): string => t(`goals.helpers.status.${status}`)

export const progressModeLabel = (mode: GoalProgressMode, t: Translate = translate): string => t(`goals.helpers.progressMode.${mode}`)

export const filterOptions = (t: Translate = translate): { value: GoalFilter; label: string }[] =>
  (["active", "paused", "done", "all"] as const).map((value) => ({ value, label: t(`goals.helpers.filter.${value}`) }))

export const sortOptions = (t: Translate = translate): { value: GoalSort; label: string }[] =>
  (["manual", "deadline", "progress", "recent"] as const).map((value) => ({ value, label: t(`goals.helpers.sort.${value}`) }))

export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return "0"
  return new Intl.NumberFormat(currentIntlLocale(), { maximumFractionDigits: 2 }).format(n)
}

/** «12 / 24 книги» · «12 книг» · «45%» · «3 из 5 шагов» · «по привычкам» */
export function progressCaption(goal: {
  progressMode: string
  currentValue: number
  targetValue: number | null
  unit: string | null
  manualProgress: number | null
  steps: { done: number; total: number }
}, t: Translate = translate): string {
  const unit = goal.unit?.trim() ? ` ${goal.unit.trim()}` : ""
  if (goal.progressMode === "habits") return t("goals.helpers.caption.habits")
  if (goal.progressMode === "steps") {
    if (goal.steps.total === 0) return t("goals.helpers.caption.noSteps")
    return t("goals.helpers.caption.steps", { done: goal.steps.done, count: goal.steps.total })
  }
  if (goal.progressMode === "manual") {
    return goal.manualProgress == null ? t("goals.helpers.caption.noProgress") : `${Math.round(goal.manualProgress)}%`
  }
  if (goal.targetValue != null && goal.targetValue > 0) {
    return `${formatNumber(goal.currentValue)} / ${formatNumber(goal.targetValue)}${unit}`
  }
  return `${formatNumber(goal.currentValue)}${unit}`
}

type Sortable = {
  id: string
  title: string
  description: string | null
  category: string | null
  status: string
  progress: number | null
  deadline: Date | string | number | null
  updatedAt: Date | string | number | null
  createdAt: Date | string | number | null
  sortOrder: number
}

export function matchesFilter(status: string, filter: GoalFilter): boolean {
  if (filter === "all") return true
  if (filter === "active") return status === "active"
  if (filter === "paused") return status === "paused"
  return status === "done" || status === "cancelled"
}

export function matchesSearch(goal: { title: string; description: string | null; category: string | null }, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [goal.title, goal.description ?? "", goal.category ?? ""].some((s) => s.toLowerCase().includes(q))
}

export function sortGoals<T extends Sortable>(goals: T[], sort: GoalSort, now = new Date()): T[] {
  const list = [...goals]
  const time = (v: Date | string | number | null) => toDate(v)?.getTime() ?? 0
  switch (sort) {
    case "deadline":
      return list.sort((a, b) => {
        const da = toDate(a.deadline)?.getTime()
        const db = toDate(b.deadline)?.getTime()
        if (da == null && db == null) return a.sortOrder - b.sortOrder
        if (da == null) return 1
        if (db == null) return -1
        return da - db
      })
    case "progress":
      return list.sort((a, b) => (b.progress ?? -1) - (a.progress ?? -1) || a.sortOrder - b.sortOrder)
    case "recent":
      return list.sort((a, b) => time(b.updatedAt ?? b.createdAt) - time(a.updatedAt ?? a.createdAt))
    default:
      void now
      return list.sort((a, b) => a.sortOrder - b.sortOrder || time(b.createdAt) - time(a.createdAt))
  }
}

export function filterGoals<T extends Sortable>(goals: T[], opts: { filter: GoalFilter; query: string; sort: GoalSort }): T[] {
  return sortGoals(
    goals.filter((g) => matchesFilter(g.status, opts.filter) && matchesSearch(g, opts.query)),
    opts.sort,
  )
}

/**
 * The owner dragged a (possibly filtered) subset into `visibleOrder`.
 * Returns the full id order with those items re-slotted into the subset's positions.
 */
export function mergeReorder(allIds: string[], visibleOrder: string[]): string[] {
  const visible = new Set(visibleOrder)
  let i = 0
  return allIds.map((id) => (visible.has(id) ? visibleOrder[i++]! : id))
}

export function arrayMove<T>(list: T[], from: number, to: number): T[] {
  const next = [...list]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item as T)
  return next
}

export type GoalEventKind = "created" | "status" | "progress" | "milestone" | "note" | (string & {})

/** Human line for a history event. */
export function eventLabel(event: { kind: GoalEventKind; body: string | null; value: number | null }, unit?: string | null, t: Translate = translate): string {
  switch (event.kind) {
    case "created":
      return t("goals.helpers.event.created")
    case "status": {
      const s = event.body as GoalStatus | null
      return s && isGoalStatus(s) ? t("goals.helpers.event.status", { status: statusLabel(s, t).toLowerCase() }) : t("goals.helpers.event.statusChanged")
    }
    case "progress": {
      if (event.body === "manual") return t("goals.helpers.event.progressManual", { value: event.value ?? 0 })
      const u = unit?.trim() ? ` ${unit.trim()}` : ""
      return t("goals.helpers.event.progressValue", { value: `${formatNumber(event.value ?? 0)}${u}` })
    }
    case "milestone": {
      const body = event.body ?? ""
      if (body.startsWith("✓ ")) return t("goals.helpers.event.stepDone", { title: body.slice(2) })
      if (body.startsWith("↺ ")) return t("goals.helpers.event.stepReopened", { title: body.slice(2) })
      return body || t("goals.helpers.event.stepChanged")
    }
    case "note":
      return event.body ?? ""
    default:
      return event.body ?? event.kind
  }
}

export const linkKindLabel = (kind: "habit" | "board_task" | "reminder", form: "one" | "many", t: Translate = translate): string =>
  t(`goals.helpers.linkKind.${kind}.${form}`)

export const CURATED_EMOJI = [
  "🎯", "🚀", "🔥", "💪", "🏃", "🧘", "📚", "✍️", "🎓", "💼", "💰", "🏦",
  "🏠", "🚗", "✈️", "🌍", "🏔️", "🏊", "🚴", "⚽", "🎸", "🎨", "📷", "🎬",
  "💻", "🧠", "🗣️", "❤️", "👨‍👩‍👧", "🐶", "🌱", "🍎", "🥗", "😴", "🧹", "🛠️",
  "📈", "🏆", "⭐", "🌟", "🎉", "🧩", "🔑", "🕊️", "☀️", "🌙", "🧭", "🗺️",
]

const CATEGORY_KEYS = ["health", "career", "finance", "study", "family", "sport", "creativity", "travel", "home"] as const
export const defaultCategories = (t: Translate = translate): string[] => CATEGORY_KEYS.map((k) => t(`goals.helpers.category.${k}`))

/** Unique non-empty categories from goals plus defaults, existing first. */
export function categorySuggestions(goals: Array<{ category: string | null }>, extra: string[] = defaultCategories()): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const c of [...goals.map((g) => g.category ?? ""), ...extra]) {
    const t = c.trim()
    const key = t.toLowerCase()
    if (!t || seen.has(key)) continue
    seen.add(key)
    out.push(t)
  }
  return out
}

export type GoalCounts = { active: number; paused: number; done: number; all: number }

export function countGoals(goals: Array<{ status: string }>): GoalCounts {
  return goals.reduce<GoalCounts>(
    (acc, g) => {
      if (g.status === "active") acc.active++
      else if (g.status === "paused") acc.paused++
      else acc.done++
      acc.all++
      return acc
    },
    { active: 0, paused: 0, done: 0, all: 0 },
  )
}

/** «3 в работе · 1 достигнута» for the header meta. */
export function countsMeta(c: GoalCounts, t: Translate = translate): string | null {
  if (c.all === 0) return null
  const parts: string[] = []
  if (c.active) parts.push(t("goals.helpers.counts.active", { count: c.active }))
  if (c.paused) parts.push(t("goals.helpers.counts.paused", { count: c.paused }))
  if (c.done) parts.push(t("goals.helpers.counts.done", { count: c.done }))
  return parts.join(" · ")
}
