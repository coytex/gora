import { z } from "zod"
import { router, publicProcedure } from "../index"
import * as evoMemory from "../../life/evo-memory"

const outcomeSchema = z.enum(["success", "fail", "partial"])

export const experiencesRouter = router({
  list: publicProcedure
    .input(
      z
        .object({
          modeId: z.string().nullable().optional(),
          limit: z.number().optional(),
        })
        .optional(),
    )
    .query(({ input }) => evoMemory.listExperiences(input)),

  search: publicProcedure
    .input(
      z.object({
        query: z.string(),
        modeId: z.string().nullable().optional(),
        outcome: outcomeSchema.or(z.string()).optional(),
        limit: z.number().optional(),
      }),
    )
    .query(({ input }) => evoMemory.searchExperiences(input)),

  synthesizeContext: publicProcedure
    .input(
      z.object({
        query: z.string(),
        modeId: z.string().nullable().optional(),
        limit: z.number().optional(),
      }),
    )
    .query(({ input }) =>
      evoMemory.synthesizeContextBlock(input.query, {
        modeId: input.modeId,
        limit: input.limit,
      }),
    ),

  record: publicProcedure
    .input(
      z.object({
        task: z.string().min(1),
        contextSummary: z.string().optional(),
        strategy: z.string().optional(),
        lesson: z.string().optional(),
        outcome: outcomeSchema.or(z.string()).optional(),
        tags: z.array(z.string()).optional(),
        modeId: z.string().nullable().optional(),
        sourceChatId: z.string().nullable().optional(),
      }),
    )
    .mutation(({ input }) => evoMemory.recordExperience(input)),

  evolveAfterTurn: publicProcedure
    .input(
      z.object({
        userMsg: z.string(),
        assistantMsg: z.string(),
        modeId: z.string().nullable().optional(),
        sourceChatId: z.string().nullable().optional(),
        persistFact: z.boolean().optional(),
      }),
    )
    .mutation(({ input }) =>
      evoMemory.evolveAfterTurn(input.userMsg, input.assistantMsg, {
        modeId: input.modeId,
        sourceChatId: input.sourceChatId,
        persistFact: input.persistFact,
      }),
    ),

  delete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => evoMemory.deleteExperience(input.id)),
})
