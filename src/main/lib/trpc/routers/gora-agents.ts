import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { router, publicProcedure } from "../index"
import { agentProjectModeSchema, createAgentInputSchema, updateAgentInputSchema } from "../../../../shared/gora-agents"
import {
  GoraAgentError, archiveAgent, createAgent, duplicateAgent, getAgent, listAgents, updateAgent,
} from "../../gora-agents/store"
import { AgentChatError, archiveAgentConversation, deleteAgentConversation, listAgentConversations, openAgentConversation } from "../../gora-agents/chats"
import { getProjectAgentMode, setProjectAgentMode } from "../../gora-agents/project-mode"
import { draftAgentPrompt } from "../../gora-agents/draft"

function guard<T>(run: () => T): T {
  try {
    return run()
  } catch (error) {
    if (error instanceof AgentChatError) throw new TRPCError({ code: error.code === "not_found" ? "NOT_FOUND" : "CONFLICT", message: error.message })
    if (error instanceof GoraAgentError) {
      const code = error.code === "not_found" ? "NOT_FOUND" : error.code === "conflict" ? "CONFLICT" : "BAD_REQUEST"
      throw new TRPCError({ code, message: error.message })
    }
    throw error
  }
}

/** System agents (Агенты): roles with their own prompt, skills, model and tools, each with a direct chat. */
export const goraAgentsRouter = router({
  list: publicProcedure
    .input(z.object({ includeArchived: z.boolean().optional() }).optional())
    .query(({ input }) => listAgents({ includeArchived: input?.includeArchived })),

  get: publicProcedure
    .input(z.object({ id: z.string().min(1) }))
    .query(({ input }) => getAgent(input.id)),

  create: publicProcedure
    .input(createAgentInputSchema)
    .mutation(({ input }) => guard(() => createAgent(input))),

  update: publicProcedure
    .input(updateAgentInputSchema)
    .mutation(({ input }) => guard(() => updateAgent(input.id, input.patch))),

  /** Removes an agent from use (kept, with its chats); `archived: false` brings it back. */
  archive: publicProcedure
    .input(z.object({ id: z.string().min(1), archived: z.boolean().optional() }))
    .mutation(({ input }) => guard(() => archiveAgent(input.id, input.archived ?? true))),

  duplicate: publicProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(({ input }) => guard(() => duplicateAgent(input.id))),

  /** The agent's latest conversation (or a new one with `fresh`): ids to open it in the normal chat view. */
  openChat: publicProcedure
    .input(z.object({ id: z.string().min(1), fresh: z.boolean().optional() }))
    .mutation(({ input }) => guard(() => openAgentConversation(input.id, { fresh: input.fresh }))),

  listChats: publicProcedure
    .input(z.object({ id: z.string().min(1), archived: z.boolean().optional(), keep: z.string().optional() }))
    .query(({ input }) => listAgentConversations(input.id, { archived: input.archived, keep: input.keep, hideUnused: true })),

  /** Puts one conversation with an agent into the archive (`archived: false` brings it back). */
  archiveChat: publicProcedure
    .input(z.object({ id: z.string().min(1), archived: z.boolean().optional() }))
    .mutation(({ input }) => guard(() => archiveAgentConversation(input.id, input.archived ?? true))),

  /** Deletes one conversation with an agent for good. */
  deleteChat: publicProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(({ input }) => guard(() => deleteAgentConversation(input.id))),

  getProjectMode: publicProcedure
    .input(z.object({ projectId: z.string().min(1) }))
    .query(({ input }) => ({ mode: getProjectAgentMode(input.projectId) })),

  setProjectMode: publicProcedure
    .input(z.object({ projectId: z.string().min(1), mode: agentProjectModeSchema }))
    .mutation(({ input }) => ({ mode: setProjectAgentMode(input.projectId, input.mode) })),

  /** «Попросить Гору составить»: a draft of the agent's prompt from its name and purpose. */
  draftPrompt: publicProcedure
    .input(z.object({ name: z.string().max(80).default(""), description: z.string().max(600).default(""), current: z.string().max(20_000).optional() }))
    .mutation(async ({ input }) => ({ prompt: await draftAgentPrompt(input) })),

  /** Skill name → the active agents that attach it (the badge «используется агентами» in the skills tab). */
  skillUsage: publicProcedure.query(() => {
    const usage: Record<string, Array<{ id: string; slug: string; name: string }>> = {}
    for (const agent of listAgents()) {
      for (const skill of agent.skills) (usage[skill] ??= []).push({ id: agent.id, slug: agent.slug, name: agent.name })
    }
    return usage
  }),
})
