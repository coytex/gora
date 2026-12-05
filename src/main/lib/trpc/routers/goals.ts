import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { router, publicProcedure } from "../index"
import * as goalsLife from "../../life/goals"
import { getGrowth } from "../../life/growth"

function run<T>(fn: () => T): T {
  try {
    return fn()
  } catch (error) {
    if (error instanceof goalsLife.GoalError) {
      throw new TRPCError({ code: error.code, message: error.message })
    }
    throw error
  }
}

const goalFields = {
  title: z.string().max(500).optional(),
  description: z.string().max(20_000).nullable().optional(),
  emoji: z.string().max(16).nullable().optional(),
  category: z.string().max(100).nullable().optional(),
  color: z.string().max(32).nullable().optional(),
  targetValue: z.number().nullable().optional(),
  currentValue: z.number().optional(),
  unit: z.string().max(50).nullable().optional(),
  deadline: z.number().nullable().optional(),
  status: z.enum(goalsLife.GOAL_STATUSES).optional(),
  progressMode: z.enum(goalsLife.GOAL_PROGRESS_MODES).optional(),
  manualProgress: z.number().min(0).max(100).nullable().optional(),
}

export const goalsRouter = router({
  /** Goals in the owner's order, each with progress, next step, steps and link counts. */
  list: publicProcedure
    .input(z.object({ status: z.enum(goalsLife.GOAL_STATUSES).optional() }).optional())
    .query(({ input }) => goalsLife.listGoals({ status: input?.status })),

  /** One goal with its steps, resolved links and history. */
  get: publicProcedure
    .input(z.object({ id: z.string() }))
    .query(({ input }) => run(() => goalsLife.getGoal(input.id))),

  create: publicProcedure
    .input(z.object({ ...goalFields, title: z.string().min(1).max(500), milestones: z.array(z.string().max(500)).max(100).optional() }))
    .mutation(({ input }) => run(() => goalsLife.createGoal(input))),

  /** Returns `{ goal, completedNow }` — completedNow: this change completed the goal. */
  update: publicProcedure
    .input(z.object({ id: z.string(), ...goalFields }))
    .mutation(({ input }) => {
      const { id, ...rest } = input
      return run(() => goalsLife.updateGoal(id, rest))
    }),

  /** Soft delete; `restore` undoes it. */
  delete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => run(() => goalsLife.deleteGoal(input.id))),

  restore: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => run(() => goalsLife.restoreGoal(input.id))),

  reorder: publicProcedure
    .input(z.object({ ids: z.array(z.string()).max(1000) }))
    .mutation(({ input }) => goalsLife.reorderGoals(input.ids)),

  milestoneAdd: publicProcedure
    .input(z.object({ goalId: z.string(), title: z.string().min(1).max(500), dueDate: z.number().nullable().optional() }))
    .mutation(({ input }) => run(() => goalsLife.addMilestone(input.goalId, input.title, input.dueDate))),

  milestoneUpdate: publicProcedure
    .input(z.object({ id: z.string(), title: z.string().max(500).optional(), done: z.boolean().optional(), dueDate: z.number().nullable().optional() }))
    .mutation(({ input }) => {
      const { id, ...rest } = input
      return run(() => goalsLife.updateMilestone(id, rest))
    }),

  milestoneDelete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => run(() => goalsLife.deleteMilestone(input.id))),

  milestoneReorder: publicProcedure
    .input(z.object({ goalId: z.string(), ids: z.array(z.string()).max(500) }))
    .mutation(({ input }) => goalsLife.reorderMilestones(input.goalId, input.ids)),

  link: publicProcedure
    .input(z.object({ goalId: z.string(), kind: z.enum(goalsLife.GOAL_LINK_KINDS), targetId: z.string() }))
    .mutation(({ input }) => run(() => goalsLife.linkGoal(input.goalId, input.kind, input.targetId))),

  unlink: publicProcedure
    .input(z.object({ linkId: z.string() }))
    .mutation(({ input }) => goalsLife.unlinkGoal(input.linkId)),

  noteAdd: publicProcedure
    .input(z.object({ goalId: z.string(), body: z.string().min(1).max(20_000) }))
    .mutation(({ input }) => run(() => goalsLife.addGoalNote(input.goalId, input.body))),

  /** «Рост»: goals with their habits + unlinked habits + today's habit progress (the caller's local day). */
  growth: publicProcedure
    .input(z.object({ today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), startMs: z.number().optional(), endMs: z.number().optional() }))
    .query(({ input }) => getGrowth({ today: input.today })),

  /** Moves a habit to a goal; `goalId: null` unlinks it («Просто привычки»). */
  linkHabit: publicProcedure
    .input(z.object({ habitId: z.string(), goalId: z.string().nullable() }))
    .mutation(({ input }) => run(() => goalsLife.linkHabit(input.habitId, input.goalId))),

  noteDelete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => goalsLife.deleteGoalNote(input.id)),
})
