/**
 * `telegramBusiness.*`: the settings of Telegram Business chat automation (connections, the answering agent, who it
 * answers, what is stored). Owner only, like the rest of the Telegram settings: an agent token never configures
 * which model talks to the owner's customers.
 */
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { listAgents } from "../../gora-agents/store"
import { BusinessServiceError } from "../../telegram/business/service"
import { businessSettingsPatchSchema } from "../../telegram/business/settings"
import { getTelegramService } from "../../telegram/service"
import { publicProcedure, router } from "../index"

const ownerProcedure = publicProcedure.use(({ ctx, next }) => {
  if (ctx.identity.kind === "agent") throw new TRPCError({ code: "FORBIDDEN", message: "Telegram settings are for the owner." })
  return next()
})

function guarded<T>(work: () => T): T {
  try {
    return work()
  } catch (error) {
    if (error instanceof BusinessServiceError) throw new TRPCError({ code: error.code === "not_found" ? "NOT_FOUND" : "BAD_REQUEST", message: error.message })
    throw error
  }
}

const connectionId = z.string().min(1).max(200)
const customerId = z.string().regex(/^\d{1,20}$/)

export const telegramBusinessRouter = router({
  /** Connections with their settings and counts (no message text). */
  overview: ownerProcedure.query(() => getTelegramService().business.overview()),
  /** System agents the owner may pick as the handler. */
  handlers: ownerProcedure.query(() => listAgents().filter((agent) => !agent.archived).map((agent) => ({ slug: agent.slug, name: agent.name }))),
  updateSettings: ownerProcedure
    .input(z.object({ connectionId, patch: businessSettingsPatchSchema }))
    .mutation(({ input }) => guarded(() => getTelegramService().business.updateSettings(input.connectionId, input.patch))),
  /** Who wrote, whether the agent is paused or blocked there, how many messages are stored: never the messages. */
  chats: ownerProcedure.input(z.object({ connectionId })).query(({ input }) => guarded(() => getTelegramService().business.chats(input.connectionId))),
  setChatBlocked: ownerProcedure
    .input(z.object({ connectionId, customerId, blocked: z.boolean() }))
    .mutation(({ input }) => guarded(() => { getTelegramService().business.setChatBlocked(input.connectionId, input.customerId, input.blocked); return { ok: true as const } })),
  clearPause: ownerProcedure
    .input(z.object({ connectionId, customerId }))
    .mutation(({ input }) => guarded(() => { getTelegramService().business.clearPause(input.connectionId, input.customerId); return { ok: true as const } })),
  /** Delete every stored customer message of the connection now. */
  purge: ownerProcedure.input(z.object({ connectionId })).mutation(({ input }) => guarded(() => { getTelegramService().business.purge(input.connectionId); return { ok: true as const } })),
  forget: ownerProcedure.input(z.object({ connectionId })).mutation(({ input }) => ({ ok: getTelegramService().business.forget(input.connectionId) })),
})
