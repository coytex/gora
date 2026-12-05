import { z } from "zod"
import { router, publicProcedure } from "../index"
import * as chatModesLife from "../../life/chat-modes"
import { localizeSeeded } from "../../seeded-names"

export const chatModesRouter = router({
  // The seeded default name is shown in the owner's language until they rename it.
  list: publicProcedure.query(() => chatModesLife.listChatModes().map((m) => localizeSeeded(m))),

  get: publicProcedure
    .input(z.object({ id: z.string() }))
    .query(({ input }) => localizeSeeded(chatModesLife.getChatMode(input.id))),

  getActive: publicProcedure.query(() => localizeSeeded(chatModesLife.getActiveChatMode())),

  setActive: publicProcedure
    .input(z.object({ id: z.string().nullable() }))
    .mutation(({ input }) => localizeSeeded(chatModesLife.setActiveChatMode(input.id))),

  create: publicProcedure
    .input(
      z.object({
        name: z.string().min(1),
        systemPrompt: z.string().optional(),
        sortOrder: z.number().optional(),
      }),
    )
    .mutation(({ input }) => chatModesLife.createChatMode(input)),

  update: publicProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        systemPrompt: z.string().optional(),
        sortOrder: z.number().optional(),
      }),
    )
    .mutation(({ input }) => localizeSeeded(chatModesLife.updateChatMode(input))),

  delete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => chatModesLife.deleteChatMode(input.id)),
})
