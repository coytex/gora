import { z } from "zod"
import { router, publicProcedure } from "../index"
import * as conversations from "../../life/document-chat"

const scope = z.object({ chatId: z.string(), spaceId: z.string() })
export const documentChatRouter = router({
  /** spaceId omitted = the chats of every space («Обзор»). `search` looks in titles and message text. */
  list: publicProcedure.input(z.object({
    spaceId: z.string().optional(), state: z.enum(["active", "archived", "trash"]).default("active"),
    search: z.string().max(200).optional(), limit: z.number().int().min(1).max(200).optional(), offset: z.number().int().min(0).optional(),
  })).query(({ input }) => conversations.listDocumentConversations(input.spaceId ?? null, input.state, input)),
  get: publicProcedure.input(z.object({ chatId: z.string(), spaceId: z.string().optional() }))
    .query(({ input }) => conversations.getDocumentConversation(input.chatId, input.spaceId)),
  /** The row is created by the first message, never by opening an empty chat. */
  create: publicProcedure.input(z.object({
    spaceId: z.string(), agentId: z.string().nullish(), provider: z.string().nullish(), model: z.string().nullish(), title: z.string().max(120).nullish(),
  })).mutation(({ input }) => conversations.createDocumentConversation(input.spaceId, input)),
  rename: publicProcedure.input(scope.extend({ name: z.string().trim().min(1).max(300) }))
    .mutation(({ input }) => conversations.renameDocumentConversation(input)),
  archive: publicProcedure.input(scope).mutation(({ input }) => conversations.archiveDocumentConversation(input)),
  restore: publicProcedure.input(scope).mutation(({ input }) => conversations.restoreDocumentConversation(input)),
  trash: publicProcedure.input(scope).mutation(({ input }) => conversations.trashDocumentConversation(input)),
  deleteForever: publicProcedure.input(scope).mutation(({ input }) => conversations.deleteDocumentConversationForever(input)),
  setAgent: publicProcedure.input(scope.extend({ agentId: z.string().nullable() })).mutation(({ input }) => conversations.setDocumentConversationAgent(input)),
  setEngine: publicProcedure.input(scope.extend({ provider: z.string().max(80).nullable(), model: z.string().max(200).nullable() }))
    .mutation(({ input }) => conversations.setDocumentConversationEngine(input)),
})
