/**
 * Shapes for the «Рост» page. `goals.growth` is being added on the server;
 * these mirror its contract and every consumer reads the new fields
 * defensively (missing arrays → empty, missing flags → false).
 */
import type { GoalSummary } from "../goals/goal-types"

export type GrowthHabit = {
  id: string
  name: string
  color: string | null
  dueToday: boolean
  doneToday: boolean
  streak: number
  /** Last 7 days, oldest first. Either plain booleans or `{ done }` objects. */
  week: Array<boolean | { done: boolean }>
  /** Last 35 days, oldest first. */
  month: boolean[]
  /** JS weekdays (0 = Sunday). Empty → every day. */
  scheduleDays: number[]
  /** "HH:mm" or null. */
  reminderTime: string | null
  paused: boolean
  sortOrder: number
}

export type GrowthGoal = GoalSummary & { habits: GrowthHabit[] }

export type GrowthData = {
  goals: GrowthGoal[]
  looseHabits: GrowthHabit[]
  today: { done: number; total: number }
}

export type GrowthFilter = "active" | "paused" | "done"

/** Group id for the unlinked habits block. */
export const LOOSE = "__loose__"
