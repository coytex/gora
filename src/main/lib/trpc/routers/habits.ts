import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { router, publicProcedure } from "../index"
import * as habitsLife from "../../life/habits"
import { tm } from "../../i18n"

function run<T>(operation: () => T): T {
  try {
    return operation()
  } catch (error) {
    if (error instanceof habitsLife.HabitError) throw new TRPCError({ code: error.code, message: error.message })
    throw error
  }
}

// Messages are resolved when a check fails (the interface language can change at runtime).
const lazyMessage = (key: string) => () => ({ message: tm(key) })
const weekday = z.number().int().refine((value) => value >= 0 && value <= 6, lazyMessage("srvConnection.habits.weekdays"))
const hhmm = z.string().refine((value) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value), lazyMessage("srvConnection.habits.timeFormat"))

export const habitsRouter = router({
  list: publicProcedure
    .input(
      z
        .object({
          type: z.string().optional(),
          activeOnly: z.boolean().optional(),
          includeArchived: z.boolean().optional(),
        })
        .optional(),
    )
    .query(({ input }) => habitsLife.listHabits(input)),

  create: publicProcedure
    .input(
      z.object({
        name: z.string().trim().max(200).refine((value) => value.length >= 1, lazyMessage("srvConnection.habits.nameRequired")),
        type: z.enum(["good", "bad"]).optional().default("good"),
        frequency: z.string().max(32).optional().default("daily"),
        goalDays: z.number().int().min(1).max(36500).nullable().optional(),
        color: z.string().max(32).nullable().optional(),
        targetPerPeriod: z.number().int().min(1).max(100).optional(),
        schedule: z.array(weekday).max(7).optional(),
        reminderTime: hhmm.nullable().optional(),
      }),
    )
    .mutation(({ input }) => run(() => habitsLife.createHabit(input))),

  update: publicProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string().trim().max(200).refine((value) => value.length >= 1, lazyMessage("srvConnection.habits.nameRequired")).optional(),
        type: z.enum(["good", "bad"]).optional(),
        frequency: z.string().max(32).optional(),
        goalDays: z.number().int().min(1).max(36500).nullable().optional(),
        color: z.string().max(32).nullable().optional(),
        targetPerPeriod: z.number().int().min(1).max(100).optional(),
        isActive: z.boolean().optional(),
        schedule: z.array(weekday).max(7).optional(),
        reminderTime: hhmm.or(z.literal("")).nullable().optional(),
      }),
    )
    .mutation(({ input }) => run(() => habitsLife.updateHabit(input))),

  /** Pause (stays visible, not due) / resume. */
  setPaused: publicProcedure
    .input(z.object({ id: z.string(), paused: z.boolean() }))
    .mutation(({ input }) => run(() => habitsLife.setHabitPaused(input.id, input.paused))),

  /** Archive (hidden, inactive, history kept) / unarchive. */
  archive: publicProcedure
    .input(z.object({ id: z.string(), archived: z.boolean() }))
    .mutation(({ input }) => run(() => habitsLife.archiveHabit(input.id, input.archived))),

  reorder: publicProcedure
    .input(z.object({ ids: z.array(z.string()).max(500) }))
    .mutation(({ input }) => run(() => habitsLife.reorderHabits(input.ids))),

  delete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => habitsLife.deleteHabit(input.id)),

  logsList: publicProcedure
    .input(
      z.object({
        habitId: z.string().optional(),
        from: z.string().optional(),
        to: z.string().optional(),
      }),
    )
    .query(({ input }) => habitsLife.listLogs(input)),

  logToggle: publicProcedure
    .input(z.object({ habitId: z.string(), date: z.string() }))
    .mutation(({ input }) => habitsLife.toggleLog(input.habitId, input.date)),

  logCompletion: publicProcedure
    .input(
      z.object({
        habitId: z.string(),
        date: z.string().optional(),
        value: z.number().optional(),
      }),
    )
    .mutation(({ input }) =>
      habitsLife.logCompletion(input.habitId, input.date, input.value),
    ),

  undoCompletion: publicProcedure
    .input(z.object({ habitId: z.string(), date: z.string().optional() }))
    .mutation(({ input }) =>
      habitsLife.undoCompletion(input.habitId, input.date),
    ),

  relapsesList: publicProcedure
    .input(z.object({ habitId: z.string().optional() }).optional())
    .query(({ input }) => habitsLife.listRelapses(input?.habitId)),

  relapseAdd: publicProcedure
    .input(
      z.object({
        habitId: z.string(),
        note: z.string().optional(),
        trigger: z.string().optional(),
      }),
    )
    .mutation(({ input }) => habitsLife.logRelapse(input)),

  relapseDelete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => habitsLife.deleteRelapse(input.id)),

  commentsList: publicProcedure
    .input(z.object({ habitId: z.string() }))
    .query(({ input }) => habitsLife.listComments(input.habitId)),

  commentAdd: publicProcedure
    .input(z.object({ habitId: z.string(), body: z.string().min(1) }))
    .mutation(({ input }) => habitsLife.addComment(input.habitId, input.body)),

  commentDelete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => habitsLife.deleteComment(input.id)),

  getGoodStatus: publicProcedure
    .input(z.object({ days: z.number().optional(), includeInactive: z.boolean().optional() }).optional())
    .query(({ input }) => habitsLife.getGoodStatus(input?.days ?? 7, { includeInactive: input?.includeInactive })),

  getBadStats: publicProcedure
    .input(z.object({ includeInactive: z.boolean().optional() }).optional())
    .query(({ input }) => habitsLife.getBadStats({ includeInactive: input?.includeInactive })),

  dueToday: publicProcedure.query(() => habitsLife.habitsDueToday()),
})
