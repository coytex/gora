/**
 * «Рост»: goals with their habits underneath, plus habits not linked to any
 * goal, in one read. A habit belongs to at most one goal (goal_links kind "habit").
 */
import { eq } from "drizzle-orm"
import { getDatabase } from "../db"
import { goalLinks } from "../db/schema"
import { listGoals, type GoalSummary } from "./goals"
import { habitsForDay, type TodayHabit } from "./today-overview"

export type GrowthGoal = GoalSummary & { habits: TodayHabit[] }
export type Growth = {
  goals: GrowthGoal[]
  looseHabits: TodayHabit[]
  /** Due, not paused habits done today. */
  today: { done: number; total: number }
}

export function getGrowth(input: { today: string }, nowMs = Date.now()): Growth {
  const goals = listGoals({}, nowMs)
  const { habits } = habitsForDay(input.today, { includePaused: true })
  const ordered = [...habits].sort((a, b) => a.sortOrder - b.sortOrder)
  const goalOfHabit = new Map<string, string>()
  const goalIds = new Set(goals.map((g) => g.id))
  for (const link of getDatabase().select({ goalId: goalLinks.goalId, targetId: goalLinks.targetId }).from(goalLinks).where(eq(goalLinks.kind, "habit")).all()) {
    if (goalIds.has(link.goalId) && !goalOfHabit.has(link.targetId)) goalOfHabit.set(link.targetId, link.goalId)
  }
  const due = habits.filter((h) => h.dueToday)
  return {
    goals: goals.map((g) => ({ ...g, habits: ordered.filter((h) => goalOfHabit.get(h.id) === g.id) })),
    looseHabits: ordered.filter((h) => !goalOfHabit.has(h.id)),
    today: { done: due.filter((h) => h.doneToday).length, total: due.length },
  }
}
