/**
 * Goals: the goal row plus its steps (milestones), links to habits / board
 * tasks / reminders and a history of notes and changes (migration 0049).
 *
 * Progress has three modes: "value" (current/target), "manual" (a % the owner
 * sets) and "steps" (done milestones + completed linked board tasks over all of
 * them). Deleting is soft (`deletedAt`) so the UI can offer «Отменить».
 */
import { currentIntlLocale, tm } from "../i18n"
import { and, asc, desc, eq, inArray, isNull, max } from "drizzle-orm"
import { getDatabase } from "../db"
import { boardTasks, goalEvents, goalLinks, goalMilestones, goals, habitLogs, habits, reminders } from "../db/schema"
import { computeStreak, shiftYmd, toYmd } from "./dates"

export const GOAL_STATUSES = ["active", "paused", "done", "cancelled"] as const
export type GoalStatus = (typeof GOAL_STATUSES)[number]
export const GOAL_PROGRESS_MODES = ["value", "manual", "steps", "habits"] as const
export type GoalProgressMode = (typeof GOAL_PROGRESS_MODES)[number]
export const GOAL_LINK_KINDS = ["habit", "board_task", "reminder"] as const
export type GoalLinkKind = (typeof GOAL_LINK_KINDS)[number]

type GoalRow = typeof goals.$inferSelect
type MilestoneRow = typeof goalMilestones.$inferSelect

export class GoalError extends Error {
  constructor(readonly code: "NOT_FOUND" | "BAD_REQUEST", message: string) {
    super(message)
  }
}

const DAY_MS = 86_400_000

function now(): Date {
  return new Date()
}

function requireGoal(id: string): GoalRow {
  const row = getDatabase().select().from(goals).where(and(eq(goals.id, id), isNull(goals.deletedAt))).get()
  if (!row) throw new GoalError("NOT_FOUND", tm("srvLife.goals.notFound"))
  return row
}

function logEvent(goalId: string, kind: string, body: string | null, value: number | null = null): void {
  getDatabase().insert(goalEvents).values({ goalId, kind, body, value }).run()
}

function touch(goalId: string): void {
  getDatabase().update(goals).set({ updatedAt: now() }).where(eq(goals.id, goalId)).run()
}

/** Pure: the 0–100 progress of a goal, or null when it can't be measured. */
export function goalProgress(goal: { progressMode: string; currentValue: number; targetValue: number | null; manualProgress: number | null; status: string }, steps: { done: number; total: number }, habitConsistency: number | null = null): number | null {
  if (goal.status === "done") return 100
  if (goal.progressMode === "habits") return habitConsistency
  if (goal.progressMode === "manual") return goal.manualProgress == null ? null : Math.min(100, Math.max(0, Math.round(goal.manualProgress)))
  if (goal.progressMode === "steps") return steps.total > 0 ? Math.round((steps.done / steps.total) * 100) : null
  if (goal.targetValue == null || goal.targetValue <= 0) return null
  return Math.min(100, Math.max(0, Math.round((goal.currentValue / goal.targetValue) * 100)))
}

/** Pure: the first open step, else the pace to a future deadline, else null. */
export function nextGoalStep(goal: { description: string | null; currentValue: number; targetValue: number | null; unit: string | null; deadline: Date | null }, milestones: Array<{ title: string; done: number }>, nowMs: number): string | null {
  const open = milestones.find((m) => !m.done)
  if (open) return open.title
  const line = (goal.description ?? "").split("\n").map((l) => l.match(/^\s*[-*]\s*\[ \]\s*(.+)$/)?.[1]?.trim()).find(Boolean)
  if (line) return line
  const unit = goal.unit?.trim() ? ` ${goal.unit.trim()}` : ""
  if (goal.targetValue != null && goal.targetValue > goal.currentValue) {
    const left = goal.targetValue - goal.currentValue
    if (goal.deadline) {
      const days = Math.ceil((goal.deadline.getTime() - nowMs) / DAY_MS)
      if (days > 1) {
        const perDay = left / days
        const pace = perDay >= 10 ? Math.ceil(perDay) : Math.ceil(perDay * 10) / 10
        return tm("srvLife.goals.perDay", { pace: pace.toLocaleString(currentIntlLocale()), unit })
      }
    }
  }
  // A bare remainder («ещё 15 000») is not a step: no next step then.
  return null
}

/** Window of the «по привычкам» progress mode. */
export const HABIT_CONSISTENCY_DAYS = 28

/**
 * Pure: how consistently habits were done — done scheduled days over all
 * scheduled days in the window ending `today` (0–100), or null with nothing scheduled.
 */
export function habitConsistency(items: Array<{ schedule: number[]; dates: Set<string> }>, today: string, days = HABIT_CONSISTENCY_DAYS): number | null {
  let due = 0
  let done = 0
  for (const item of items) {
    for (let i = 0; i < days; i++) {
      const date = shiftYmd(today, -i)
      const [y, m, d] = date.split("-").map(Number)
      if (!item.schedule.includes(new Date(Date.UTC(y, m - 1, d)).getUTCDay())) continue
      due += 1
      if (item.dates.has(date)) done += 1
    }
  }
  return due > 0 ? Math.round((done / due) * 100) : null
}

function parseSchedule(raw: string | null | undefined): number[] {
  try {
    const parsed = JSON.parse(raw || "[0,1,2,3,4,5,6]")
    return Array.isArray(parsed) ? parsed.filter((n) => typeof n === "number") : [0, 1, 2, 3, 4, 5, 6]
  } catch {
    return [0, 1, 2, 3, 4, 5, 6]
  }
}

// ── read ─────────────────────────────────────────────────────────────────

export type GoalSummary = GoalRow & {
  progress: number | null
  nextStep: string | null
  daysLeft: number | null
  steps: { done: number; total: number }
  milestoneCount: number
  linkCounts: { habit: number; board_task: number; reminder: number }
}

function stepsOf(milestones: MilestoneRow[], linkedTasks: Array<{ completed: number }>): { done: number; total: number } {
  return {
    done: milestones.filter((m) => m.done).length + linkedTasks.filter((t) => t.completed === 1).length,
    total: milestones.length + linkedTasks.length,
  }
}

function summarize(goal: GoalRow, milestones: MilestoneRow[], links: Array<typeof goalLinks.$inferSelect>, tasksById: Map<string, { completed: number }>, nowMs: number, consistency: number | null = null): GoalSummary {
  const linkedTasks = links.filter((l) => l.kind === "board_task").map((l) => tasksById.get(l.targetId)).filter((t): t is { completed: number } => !!t)
  const steps = stepsOf(milestones, linkedTasks)
  const deadline = goal.deadline ? new Date(goal.deadline) : null
  return {
    ...goal,
    progress: goalProgress(goal, steps, consistency),
    nextStep: goal.status === "done" ? null : nextGoalStep({ ...goal, deadline }, milestones, nowMs),
    daysLeft: deadline ? Math.ceil((deadline.getTime() - nowMs) / DAY_MS) : null,
    steps,
    milestoneCount: milestones.length,
    linkCounts: {
      habit: links.filter((l) => l.kind === "habit").length,
      board_task: links.filter((l) => l.kind === "board_task").length,
      reminder: links.filter((l) => l.kind === "reminder").length,
    },
  }
}

function habitConsistencyByGoal(rows: GoalRow[], links: Array<typeof goalLinks.$inferSelect>): Map<string, number | null> {
  const out = new Map<string, number | null>()
  const wanted = rows.filter((g) => g.progressMode === "habits").map((g) => g.id)
  if (wanted.length === 0) return out
  const habitIds = [...new Set(links.filter((l) => l.kind === "habit" && wanted.includes(l.goalId)).map((l) => l.targetId))]
  const db = getDatabase()
  const today = toYmd()
  const schedules = new Map(habitIds.length ? db.select({ id: habits.id, schedule: habits.schedule }).from(habits).where(inArray(habits.id, habitIds)).all().map((h) => [h.id, parseSchedule(h.schedule)]) : [])
  const logs = habitIds.length ? db.select({ habitId: habitLogs.habitId, date: habitLogs.date }).from(habitLogs).where(inArray(habitLogs.habitId, habitIds)).all() : []
  for (const goalId of wanted) {
    const items = links.filter((l) => l.goalId === goalId && l.kind === "habit" && schedules.has(l.targetId))
      .map((l) => ({ schedule: schedules.get(l.targetId)!, dates: new Set(logs.filter((x) => x.habitId === l.targetId).map((x) => x.date)) }))
    out.set(goalId, habitConsistency(items, today))
  }
  return out
}

export function listGoals(input: { status?: string; includeDeleted?: boolean } = {}, nowMs = Date.now()): GoalSummary[] {
  const db = getDatabase()
  const rows = db.select().from(goals).where(input.includeDeleted ? undefined : isNull(goals.deletedAt))
    .orderBy(asc(goals.sortOrder), desc(goals.createdAt)).all()
    .filter((g) => !input.status || g.status === input.status)
  if (rows.length === 0) return []
  const ids = rows.map((g) => g.id)
  const milestones = db.select().from(goalMilestones).where(inArray(goalMilestones.goalId, ids)).orderBy(asc(goalMilestones.position)).all()
  const links = db.select().from(goalLinks).where(inArray(goalLinks.goalId, ids)).all()
  const taskIds = links.filter((l) => l.kind === "board_task").map((l) => l.targetId)
  const tasks = taskIds.length
    ? db.select({ id: boardTasks.id, completed: boardTasks.completed }).from(boardTasks).where(and(inArray(boardTasks.id, taskIds), isNull(boardTasks.deletedAt))).all()
    : []
  const tasksById = new Map(tasks.map((t) => [t.id, t]))
  const consistencyOf = habitConsistencyByGoal(rows, links)
  return rows.map((g) => summarize(g, milestones.filter((m) => m.goalId === g.id), links.filter((l) => l.goalId === g.id), tasksById, nowMs, consistencyOf.get(g.id) ?? null))
}

export type GoalDetail = GoalSummary & {
  milestones: MilestoneRow[]
  links: Array<{ id: string; kind: GoalLinkKind; targetId: string; title: string; status: string | null; streak?: number; doneToday?: boolean; missing: boolean }>
  events: Array<typeof goalEvents.$inferSelect>
}

export function getGoal(id: string, nowMs = Date.now()): GoalDetail {
  const goal = requireGoal(id)
  const db = getDatabase()
  const milestones = db.select().from(goalMilestones).where(eq(goalMilestones.goalId, id)).orderBy(asc(goalMilestones.position)).all()
  const links = db.select().from(goalLinks).where(eq(goalLinks.goalId, id)).orderBy(asc(goalLinks.createdAt)).all()
  const tasks = new Map<string, { title: string; completed: number }>()
  const taskIds = links.filter((l) => l.kind === "board_task").map((l) => l.targetId)
  if (taskIds.length) {
    for (const t of db.select({ id: boardTasks.id, title: boardTasks.title, completed: boardTasks.completed }).from(boardTasks)
      .where(and(inArray(boardTasks.id, taskIds), isNull(boardTasks.deletedAt))).all()) tasks.set(t.id, t)
  }
  const today = toYmd()
  const resolved = links.map((link) => {
    const kind = link.kind as GoalLinkKind
    if (kind === "board_task") {
      const t = tasks.get(link.targetId)
      return { id: link.id, kind, targetId: link.targetId, title: t?.title ?? tm("srvLife.goals.deletedTask"), status: t ? (t.completed === 1 ? "done" : "open") : null, missing: !t }
    }
    if (kind === "habit") {
      const h = db.select({ name: habits.name }).from(habits).where(eq(habits.id, link.targetId)).get()
      const dates = new Set(db.select({ date: habitLogs.date }).from(habitLogs).where(eq(habitLogs.habitId, link.targetId)).all().map((l) => l.date))
      return { id: link.id, kind, targetId: link.targetId, title: h?.name ?? tm("srvLife.goals.deletedHabit"), status: h ? "active" : null, streak: computeStreak(dates, today), doneToday: dates.has(today), missing: !h }
    }
    const r = db.select({ title: reminders.title, status: reminders.status }).from(reminders).where(eq(reminders.id, link.targetId)).get()
    return { id: link.id, kind, targetId: link.targetId, title: r?.title ?? tm("srvLife.goals.deletedReminder"), status: r?.status ?? null, missing: !r }
  })
  const tasksById = new Map([...tasks].map(([k, v]) => [k, { completed: v.completed }]))
  const events = db.select().from(goalEvents).where(eq(goalEvents.goalId, id)).orderBy(desc(goalEvents.createdAt)).limit(200).all()
  return { ...summarize(goal, milestones, links, tasksById, nowMs), milestones, links: resolved, events }
}

// ── write ────────────────────────────────────────────────────────────────

export type GoalInput = {
  title?: string
  description?: string | null
  emoji?: string | null
  category?: string | null
  color?: string | null
  targetValue?: number | null
  currentValue?: number
  unit?: string | null
  deadline?: number | null
  status?: GoalStatus
  progressMode?: GoalProgressMode
  manualProgress?: number | null
}

/** Whether a change just completed the goal (UI celebrates). */
export type GoalMutationResult = { goal: GoalSummary; completedNow: boolean }

function result(id: string, wasDone: boolean): GoalMutationResult {
  const goal = listGoals({ includeDeleted: true }).find((g) => g.id === id)!
  return { goal, completedNow: !wasDone && (goal.status === "done" || goal.progress === 100) }
}

function nextSortOrder(): number {
  const row = getDatabase().select({ value: max(goals.sortOrder) }).from(goals).get()
  return (row?.value ?? 0) + 1
}

export function createGoal(input: GoalInput & { title: string; milestones?: string[] }): GoalMutationResult {
  const title = input.title.trim()
  if (!title) throw new GoalError("BAD_REQUEST", tm("srvLife.goals.titleRequired"))
  const db = getDatabase()
  const row = db.insert(goals).values({
    title, description: input.description ?? null, emoji: input.emoji ?? null, category: input.category ?? null, color: input.color ?? null,
    targetValue: input.targetValue ?? null, currentValue: input.currentValue ?? 0, unit: input.unit ?? null,
    deadline: input.deadline != null ? new Date(input.deadline) : null,
    status: input.status ?? "active", progressMode: input.progressMode ?? (input.targetValue != null ? "value" : input.milestones?.length ? "steps" : "manual"),
    manualProgress: input.manualProgress ?? null, sortOrder: nextSortOrder(),
  }).returning().get()
  ;(input.milestones ?? []).map((t) => t.trim()).filter(Boolean).forEach((t, i) => {
    db.insert(goalMilestones).values({ goalId: row.id, title: t, position: i }).run()
  })
  logEvent(row.id, "created", null)
  return result(row.id, false)
}

export function updateGoal(id: string, input: GoalInput): GoalMutationResult {
  const before = requireGoal(id)
  const wasDone = before.status === "done" || listGoals({ includeDeleted: true }).find((g) => g.id === id)?.progress === 100
  const patch: Partial<typeof goals.$inferInsert> = { updatedAt: now() }
  if (input.title !== undefined) {
    const t = input.title.trim()
    if (!t) throw new GoalError("BAD_REQUEST", tm("srvLife.goals.titleRequired"))
    patch.title = t
  }
  for (const key of ["description", "emoji", "category", "color", "targetValue", "unit", "progressMode"] as const) {
    if (input[key] !== undefined) (patch as Record<string, unknown>)[key] = input[key]
  }
  if (input.currentValue !== undefined) patch.currentValue = input.currentValue
  if (input.manualProgress !== undefined) patch.manualProgress = input.manualProgress == null ? null : Math.min(100, Math.max(0, Math.round(input.manualProgress)))
  if (input.deadline !== undefined) patch.deadline = input.deadline != null ? new Date(input.deadline) : null
  if (input.status !== undefined) {
    patch.status = input.status
    patch.completedAt = input.status === "done" ? (before.completedAt ?? now()) : null
  }
  getDatabase().update(goals).set(patch).where(eq(goals.id, id)).run()
  if (input.status !== undefined && input.status !== before.status) logEvent(id, "status", input.status)
  if (input.currentValue !== undefined && input.currentValue !== before.currentValue) logEvent(id, "progress", null, input.currentValue)
  if (input.manualProgress !== undefined && input.manualProgress !== before.manualProgress && input.manualProgress != null) logEvent(id, "progress", "manual", patch.manualProgress ?? null)
  const out = result(id, wasDone)
  // Reaching 100% by value/steps does not flip the status by itself; the UI asks.
  return out
}

/** Soft delete; `restoreGoal` undoes it. */
export function deleteGoal(id: string): { success: true } {
  requireGoal(id)
  getDatabase().update(goals).set({ deletedAt: now(), updatedAt: now() }).where(eq(goals.id, id)).run()
  return { success: true }
}

export function restoreGoal(id: string): GoalMutationResult {
  const row = getDatabase().select().from(goals).where(eq(goals.id, id)).get()
  if (!row) throw new GoalError("NOT_FOUND", tm("srvLife.goals.notFound"))
  getDatabase().update(goals).set({ deletedAt: null, updatedAt: now() }).where(eq(goals.id, id)).run()
  return result(id, true)
}

export function reorderGoals(ids: string[]): { success: true } {
  const db = getDatabase()
  ids.forEach((id, index) => db.update(goals).set({ sortOrder: index + 1 }).where(eq(goals.id, id)).run())
  return { success: true }
}

// ── milestones ───────────────────────────────────────────────────────────

function requireMilestone(id: string): MilestoneRow {
  const row = getDatabase().select().from(goalMilestones).where(eq(goalMilestones.id, id)).get()
  if (!row) throw new GoalError("NOT_FOUND", tm("srvLife.goals.milestoneNotFound"))
  return row
}

function wasComplete(goalId: string): boolean {
  const g = listGoals({ includeDeleted: true }).find((x) => x.id === goalId)
  return !!g && (g.status === "done" || g.progress === 100)
}

export function addMilestone(goalId: string, title: string, dueDate?: number | null): GoalMutationResult {
  requireGoal(goalId)
  const t = title.trim()
  if (!t) throw new GoalError("BAD_REQUEST", tm("srvLife.goals.stepTextRequired"))
  const db = getDatabase()
  const last = db.select({ value: max(goalMilestones.position) }).from(goalMilestones).where(eq(goalMilestones.goalId, goalId)).get()
  db.insert(goalMilestones).values({ goalId, title: t, position: (last?.value ?? -1) + 1, dueDate: dueDate != null ? new Date(dueDate) : null }).run()
  touch(goalId)
  return result(goalId, wasComplete(goalId))
}

export function updateMilestone(id: string, input: { title?: string; done?: boolean; dueDate?: number | null }): GoalMutationResult {
  const m = requireMilestone(id)
  const before = wasComplete(m.goalId)
  const patch: Partial<typeof goalMilestones.$inferInsert> = {}
  if (input.title !== undefined) {
    const t = input.title.trim()
    if (!t) throw new GoalError("BAD_REQUEST", tm("srvLife.goals.stepTextRequired"))
    patch.title = t
  }
  if (input.done !== undefined) {
    patch.done = input.done ? 1 : 0
    patch.doneAt = input.done ? now() : null
  }
  if (input.dueDate !== undefined) patch.dueDate = input.dueDate != null ? new Date(input.dueDate) : null
  getDatabase().update(goalMilestones).set(patch).where(eq(goalMilestones.id, id)).run()
  if (input.done !== undefined && !!m.done !== input.done) logEvent(m.goalId, "milestone", `${input.done ? "✓" : "↺"} ${patch.title ?? m.title}`)
  touch(m.goalId)
  return result(m.goalId, before)
}

export function deleteMilestone(id: string): GoalMutationResult {
  const m = requireMilestone(id)
  getDatabase().delete(goalMilestones).where(eq(goalMilestones.id, id)).run()
  touch(m.goalId)
  return result(m.goalId, true)
}

export function reorderMilestones(goalId: string, ids: string[]): { success: true } {
  const db = getDatabase()
  ids.forEach((id, index) => db.update(goalMilestones).set({ position: index }).where(and(eq(goalMilestones.id, id), eq(goalMilestones.goalId, goalId))).run())
  touch(goalId)
  return { success: true }
}

// ── links & notes ────────────────────────────────────────────────────────

export function linkGoal(goalId: string, kind: GoalLinkKind, targetId: string): GoalMutationResult {
  requireGoal(goalId)
  const db = getDatabase()
  const exists = db.select({ id: goalLinks.id }).from(goalLinks).where(and(eq(goalLinks.goalId, goalId), eq(goalLinks.kind, kind), eq(goalLinks.targetId, targetId))).get()
  if (!exists) {
    // A habit belongs to one goal: linking moves it.
    if (kind === "habit") db.delete(goalLinks).where(and(eq(goalLinks.kind, "habit"), eq(goalLinks.targetId, targetId))).run()
    db.insert(goalLinks).values({ goalId, kind, targetId }).run()
  }
  touch(goalId)
  return result(goalId, wasComplete(goalId))
}

export function unlinkGoal(linkId: string): { success: true } {
  getDatabase().delete(goalLinks).where(eq(goalLinks.id, linkId)).run()
  return { success: true }
}

export function addGoalNote(goalId: string, body: string): typeof goalEvents.$inferSelect {
  requireGoal(goalId)
  const text = body.trim()
  if (!text) throw new GoalError("BAD_REQUEST", tm("srvLife.goals.noteEmpty"))
  touch(goalId)
  return getDatabase().insert(goalEvents).values({ goalId, kind: "note", body: text }).returning().get()
}

export function deleteGoalNote(id: string): { success: true } {
  getDatabase().delete(goalEvents).where(and(eq(goalEvents.id, id), eq(goalEvents.kind, "note"))).run()
  return { success: true }
}

/** Moves a habit to a goal, or out of every goal with `goalId: null` («Просто привычки»). */
export function linkHabit(habitId: string, goalId: string | null): { habitId: string; goalId: string | null } {
  const db = getDatabase()
  if (!db.select({ id: habits.id }).from(habits).where(eq(habits.id, habitId)).get()) throw new GoalError("NOT_FOUND", tm("srvLife.goals.habitNotFound"))
  if (goalId) {
    linkGoal(goalId, "habit", habitId)
  } else {
    db.delete(goalLinks).where(and(eq(goalLinks.kind, "habit"), eq(goalLinks.targetId, habitId))).run()
  }
  return { habitId, goalId }
}
