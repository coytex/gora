import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { router, publicProcedure } from "../index"
import * as dayAnalytics from "../../life/day-analytics"

const date = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })

/**
 * «Аналитика дня»: `day` reads what is stored (never calls the model),
 * `generate` makes a missing day, `regenerate` replaces a stored one.
 * A model failure comes back as `{ status: "error", error }`.
 */
export const dayAnalyticsRouter = router({
  day: publicProcedure.input(date).query(({ input }) => {
    try {
      return dayAnalytics.getDayAnalytics(input.date)
    } catch (error) {
      throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof Error ? error.message : String(error) })
    }
  }),
  generate: publicProcedure.input(date).mutation(({ input }) => dayAnalytics.generateDayAnalytics(input.date)),
  regenerate: publicProcedure.input(date).mutation(({ input }) => dayAnalytics.generateDayAnalytics(input.date, { force: true })),
  /** Dates with stored analytics, newest first. */
  dates: publicProcedure.query(() => dayAnalytics.listAnalyticsDates()),
})
