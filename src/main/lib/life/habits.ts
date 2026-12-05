import { tm } from "../i18n"
import { and, asc, desc, eq, gte, inArray, lte, ne, sql } from "drizzle-orm"
import { getDatabase } from "../db"
import {
  habitComments,
  habitLogs,
  habitRelapses,
  habits,
} from "../db/schema"
import { broadcastLifeChanged } from "./broadcast"
import {
  computeStreak,
  HABIT_MILESTONES,
  shiftYmd,
  toYmd,
} from "./dates"
import * as diary from "./diary"
import { moduleOn } from "../modules/config"

function parseSchedule(raw: string | null | undefined): number[] {
  try {
    const parsed = JSON.parse(raw || "[0,1,2,3,4,5,6]")
    return Array.isArray(parsed) ? parsed.filter((n) => typeof n === "number") : [0, 1, 2, 3, 4, 5, 6]
  } catch {
    return [0, 1, 2, 3, 4, 5, 6]
  }
}

export class HabitError extends Error {
  constructor(readonly code: "BAD_REQUEST" | "NOT_FOUND", message: string) {
    super(message)
    this.name = "HabitError"
  }
}

function getHabit(id: string) {
  const row = getDatabase().select().from(habits).where(eq(habits.id, id)).get()
  if (!row) throw new HabitError("NOT_FOUND", tm("srvLife.habits.notFound"))
  return row
}

function habitName(raw: string): string {
  const value = raw.trim()
  if (!value) throw new HabitError("BAD_REQUEST", tm("srvLife.habits.nameRequired"))
  if (value.length > 200) throw new HabitError("BAD_REQUEST", tm("srvLife.habits.nameTooLong"))
  return value
}

function habitSchedule(days: number[]): number[] {
  if (days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new HabitError("BAD_REQUEST", tm("srvLife.habits.daysFormat"))
  const unique = [...new Set(days)].sort((a, b) => a - b)
  if (!unique.length) throw new HabitError("BAD_REQUEST", tm("srvLife.habits.daysEmpty"))
  return unique
}

function habitTime(raw: string | null): string | null {
  if (raw === null || raw === "") return null
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(raw)) throw new HabitError("BAD_REQUEST", tm("srvLife.habits.timeFormat"))
  return raw
}

function habitColor(raw: string | null): string | null {
  if (raw === null || raw === "") return null
  if (!/^#[0-9a-fA-F]{6}$/.test(raw) && !/^#[0-9a-fA-F]{3}$/.test(raw) && !/^[a-zA-Z]{3,20}$/.test(raw)) {
    throw new HabitError("BAD_REQUEST", tm("srvLife.habits.colorFormat"))
  }
  return raw.toLowerCase()
}

function habitType(raw: string): string {
  if (raw !== "good" && raw !== "bad") throw new HabitError("BAD_REQUEST", tm("srvLife.habits.typeInvalid"))
  return raw
}

/** Owner order (sort_order), newest first among equals. Archived ones only with `includeArchived`. */
export function listHabits(input?: { type?: string; activeOnly?: boolean; includeArchived?: boolean }) {
  const db = getDatabase()
  const conditions = []
  if (input?.type) conditions.push(eq(habits.type, input.type))
  if (input?.activeOnly !== false) conditions.push(ne(habits.isActive, 0))
  else if (!input?.includeArchived) conditions.push(sql`${habits.archivedAt} IS NULL`)
  return db
    .select()
    .from(habits)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(asc(habits.sortOrder), desc(habits.createdAt))
    .all()
}

/** Pause (inactive) or resume. */
export function setHabitPaused(id: string, paused: boolean) {
  const current = getHabit(id)
  if (!paused && current.archivedAt) throw new HabitError("BAD_REQUEST", tm("srvLife.habits.restoreFirst"))
  return updateHabit({ id, isActive: !paused })
}

/** Archive hides the habit (and makes it inactive); unarchive brings it back active. */
export function archiveHabit(id: string, archived: boolean) {
  getHabit(id)
  const row = getDatabase()
    .update(habits)
    .set({ archivedAt: archived ? new Date() : null, isActive: archived ? 0 : 1, updatedAt: new Date() })
    .where(eq(habits.id, id))
    .returning()
    .get()
  broadcastLifeChanged("habits", "update")
  return row
}

/** `ids` in the new order; habits not listed keep their relative order after them. */
export function reorderHabits(ids: string[]) {
  if (new Set(ids).size !== ids.length) throw new HabitError("BAD_REQUEST", tm("srvLife.habits.duplicates"))
  const db = getDatabase()
  const known = ids.length ? db.select({ id: habits.id }).from(habits).where(inArray(habits.id, ids)).all() : []
  if (known.length !== ids.length) throw new HabitError("NOT_FOUND", tm("srvLife.habits.notFound"))
  const rest = listHabits({ activeOnly: false, includeArchived: true }).filter((h) => !ids.includes(h.id)).map((h) => h.id)
  db.transaction((tx) => {
    ;[...ids, ...rest].forEach((id, index) => {
      tx.update(habits).set({ sortOrder: index }).where(eq(habits.id, id)).run()
    })
  })
  broadcastLifeChanged("habits", "update")
  return listHabits({ activeOnly: false, includeArchived: true })
}

export function createHabit(input: {
  name: string
  type?: string
  frequency?: string
  goalDays?: number | null
  color?: string | null
  targetPerPeriod?: number
  schedule?: number[]
  reminderTime?: string | null
}) {
  const db = getDatabase()
  const first = db.select({ min: sql<number | null>`min(${habits.sortOrder})` }).from(habits).get()
  const row = db
    .insert(habits)
    .values({
      name: habitName(input.name),
      type: habitType(input.type ?? "good"),
      frequency: input.frequency ?? "daily",
      goalDays: input.goalDays ?? null,
      color: habitColor(input.color ?? null),
      targetPerPeriod: input.targetPerPeriod ?? 1,
      startedAt: new Date(),
      isActive: 1,
      schedule: JSON.stringify(habitSchedule(input.schedule ?? [0, 1, 2, 3, 4, 5, 6])),
      reminderTime: habitTime(input.reminderTime ?? null),
      // New habits go on top, like before ordering existed.
      sortOrder: (first?.min ?? 1) - 1,
    })
    .returning()
    .get()
  broadcastLifeChanged("habits", "create")
  return row
}

export function updateHabit(input: {
  id: string
  name?: string
  type?: string
  frequency?: string
  goalDays?: number | null
  color?: string | null
  targetPerPeriod?: number
  isActive?: boolean
  schedule?: number[]
  reminderTime?: string | null
  startedAt?: Date
}) {
  const db = getDatabase()
  getHabit(input.id)
  const patch: Record<string, unknown> = { updatedAt: new Date() }
  if (input.name !== undefined) patch.name = habitName(input.name)
  if (input.type !== undefined) patch.type = habitType(input.type)
  if (input.frequency !== undefined) patch.frequency = input.frequency
  if (input.goalDays !== undefined) patch.goalDays = input.goalDays
  if (input.color !== undefined) patch.color = habitColor(input.color)
  if (input.targetPerPeriod !== undefined)
    patch.targetPerPeriod = input.targetPerPeriod
  if (input.isActive !== undefined) patch.isActive = input.isActive ? 1 : 0
  if (input.schedule !== undefined) patch.schedule = JSON.stringify(habitSchedule(input.schedule))
  if (input.reminderTime !== undefined) patch.reminderTime = habitTime(input.reminderTime)
  if (input.startedAt !== undefined) patch.startedAt = input.startedAt
  const row = db
    .update(habits)
    .set(patch)
    .where(eq(habits.id, input.id))
    .returning()
    .get()
  broadcastLifeChanged("habits", "update")
  return row
}

export function deleteHabit(id: string) {
  const db = getDatabase()
  db.delete(habits).where(eq(habits.id, id)).run()
  broadcastLifeChanged("habits", "delete")
  return { success: true }
}

export function listLogs(input?: {
  habitId?: string
  from?: string
  to?: string
}) {
  const db = getDatabase()
  const conditions = []
  if (input?.habitId) conditions.push(eq(habitLogs.habitId, input.habitId))
  if (input?.from) conditions.push(gte(habitLogs.date, input.from))
  if (input?.to) conditions.push(lte(habitLogs.date, input.to))
  if (conditions.length === 0) {
    return db.select().from(habitLogs).orderBy(desc(habitLogs.date)).all()
  }
  return db
    .select()
    .from(habitLogs)
    .where(and(...conditions))
    .orderBy(desc(habitLogs.date))
    .all()
}

export function logCompletion(habitId: string, date?: string, value = 1) {
  const db = getDatabase()
  const ymd = date ?? toYmd()
  const existing = db
    .select()
    .from(habitLogs)
    .where(and(eq(habitLogs.habitId, habitId), eq(habitLogs.date, ymd)))
    .get()
  if (existing) {
    const row = db
      .update(habitLogs)
      .set({ value })
      .where(eq(habitLogs.id, existing.id))
      .returning()
      .get()
    broadcastLifeChanged("habits", "log")
    return { logged: true, log: row }
  }
  const row = db
    .insert(habitLogs)
    .values({ habitId, date: ymd, value })
    .returning()
    .get()
  broadcastLifeChanged("habits", "log")
  return { logged: true, log: row }
}

export function undoCompletion(habitId: string, date?: string) {
  const db = getDatabase()
  const ymd = date ?? toYmd()
  const existing = db
    .select()
    .from(habitLogs)
    .where(and(eq(habitLogs.habitId, habitId), eq(habitLogs.date, ymd)))
    .get()
  if (!existing) return { logged: false }
  db.delete(habitLogs).where(eq(habitLogs.id, existing.id)).run()
  broadcastLifeChanged("habits", "unlog")
  return { logged: false }
}

export function toggleLog(habitId: string, date: string) {
  const db = getDatabase()
  const existing = db
    .select()
    .from(habitLogs)
    .where(and(eq(habitLogs.habitId, habitId), eq(habitLogs.date, date)))
    .get()
  if (existing) return undoCompletion(habitId, date)
  return logCompletion(habitId, date)
}

export function logRelapse(input: {
  habitId: string
  note?: string
  trigger?: string
}) {
  const db = getDatabase()
  const row = db
    .insert(habitRelapses)
    .values({
      habitId: input.habitId,
      note: input.note ?? null,
      trigger: input.trigger ?? null,
    })
    .returning()
    .get()
  db.update(habits)
    .set({ startedAt: new Date(), updatedAt: new Date() })
    .where(eq(habits.id, input.habitId))
    .run()
  broadcastLifeChanged("habits", "relapse")
  return row
}

export function deleteRelapse(id: string) {
  const db = getDatabase()
  db.delete(habitRelapses).where(eq(habitRelapses.id, id)).run()
  broadcastLifeChanged("habits", "relapse_delete")
  return { success: true }
}

export function listRelapses(habitId?: string) {
  const db = getDatabase()
  if (habitId) {
    return db
      .select()
      .from(habitRelapses)
      .where(eq(habitRelapses.habitId, habitId))
      .orderBy(desc(habitRelapses.createdAt))
      .all()
  }
  return db.select().from(habitRelapses).orderBy(desc(habitRelapses.createdAt)).all()
}

export function addComment(habitId: string, body: string) {
  const db = getDatabase()
  const row = db
    .insert(habitComments)
    .values({ habitId, body })
    .returning()
    .get()
  broadcastLifeChanged("habits", "comment")
  return row
}

export function deleteComment(id: string) {
  const db = getDatabase()
  db.delete(habitComments).where(eq(habitComments.id, id)).run()
  broadcastLifeChanged("habits", "comment_delete")
  return { success: true }
}

export function listComments(habitId: string) {
  const db = getDatabase()
  return db
    .select()
    .from(habitComments)
    .where(eq(habitComments.habitId, habitId))
    .orderBy(desc(habitComments.createdAt))
    .all()
}

export function getGoodStatus(days = 7, opts: { includeInactive?: boolean } = {}) {
  const today = toYmd()
  const from = shiftYmd(today, -(days - 1))
  const good = listHabits({ type: "good", ...(opts.includeInactive ? { activeOnly: false, includeArchived: true } : {}) })
  const logs = listLogs({ from, to: today })
  const habitsOut = good.map((h) => {
    const hLogs = logs.filter((l) => l.habitId === h.id)
    const dates = new Set(hLogs.map((l) => l.date))
    const streak = computeStreak(dates, today)
    return {
      ...h,
      schedule: parseSchedule(h.schedule),
      streak,
      completedToday: dates.has(today),
    }
  })
  return { habits: habitsOut, logs, today, from, days }
}

export function getBadStats(opts: { includeInactive?: boolean } = {}) {
  const bad = listHabits({ type: "bad", ...(opts.includeInactive ? { activeOnly: false, includeArchived: true } : {}) })
  const now = Date.now()
  return bad.map((h) => {
    const started =
      h.startedAt instanceof Date
        ? h.startedAt.getTime()
        : h.startedAt
          ? new Date(h.startedAt).getTime()
          : now
    const elapsedSeconds = Math.max(0, Math.floor((now - started) / 1000))
    const days = elapsedSeconds / 86400
    const nextMilestone =
      HABIT_MILESTONES.find((m) => days < m) ?? HABIT_MILESTONES[HABIT_MILESTONES.length - 1]
    const relapses = listRelapses(h.id)
    return {
      ...h,
      schedule: parseSchedule(h.schedule),
      elapsedSeconds,
      cleanDays: Math.floor(days),
      nextMilestone,
      milestones: HABIT_MILESTONES,
      relapseCount: relapses.length,
      lastRelapse: relapses[0] ?? null,
    }
  })
}

export function habitsDueToday() {
  const today = toYmd()
  const weekday = new Date().getDay()
  const { habits: good } = getGoodStatus(7)
  return good
    .filter((h) => {
      const days = Array.isArray(h.schedule)
        ? h.schedule
        : parseSchedule(String(h.schedule ?? ""))
      return days.includes(weekday) && !h.completedToday
    })
    .map((h) => ({ id: h.id, name: h.name, color: h.color, today }))
}

export function buildTodayDigest() {
  // A module that is off has no field in the digest (the prompt leaves it out as well).
  const due = moduleOn("growth") ? habitsDueToday() : []
  const overview = moduleOn("spaces") ? diary.lifeOverview(30) : null
  return {
    habitsDue: due,
    diaryStreak: overview?.writingStreak ?? 0,
  }
}
