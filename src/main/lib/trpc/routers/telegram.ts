/**
 * `telegram.*`: the settings screen of the Telegram bot (token, start/stop, pairing codes, users, groups, bindings, the
 * audit log). All of it is the owner's: the writes sit in the `devices` area (owner-only, like pairing a phone) and an
 * agent token has no scope for any of it. The bot token goes in and never comes out: the screen sees a fingerprint.
 */
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { TELEGRAM_ROLES } from "../../../../shared/telegram"
import { getTelegramService, TelegramServiceError } from "../../telegram/service"
import { publicProcedure, router } from "../index"

const role = z.enum(TELEGRAM_ROLES)

/** Agents (tokens, prompt-injectable automation) never configure who may command the owner's Gora. */
const ownerProcedure = publicProcedure.use(({ ctx, next }) => {
  if (ctx.identity.kind === "agent") throw new TRPCError({ code: "FORBIDDEN", message: "Telegram settings are for the owner." })
  return next()
})

async function guarded<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof TelegramServiceError) throw new TRPCError({ code: error.code === "not_found" ? "NOT_FOUND" : "BAD_REQUEST", message: error.message })
    throw error
  }
}

export const telegramRouter = router({
  status: ownerProcedure.query(() => getTelegramService().status()),

  setToken: ownerProcedure.input(z.object({ token: z.string().min(10).max(200) })).mutation(({ input }) => guarded(() => getTelegramService().setToken(input.token))),
  clearToken: ownerProcedure.mutation(() => guarded(() => getTelegramService().clearToken())),
  start: ownerProcedure.mutation(() => guarded(async () => { await getTelegramService().start(); return getTelegramService().status() })),
  stop: ownerProcedure.mutation(() => guarded(async () => { await getTelegramService().stop(); return getTelegramService().status() })),
  setMode: ownerProcedure
    .input(z.object({ mode: z.enum(["polling", "webhook"]), publicUrl: z.string().url().max(300).optional() }))
    .mutation(({ input }) => guarded(async () => { await getTelegramService().setMode(input.mode, input.publicUrl); return getTelegramService().status() })),

  issuePairing: ownerProcedure.input(z.object({ role })).mutation(({ input }) => getTelegramService().issuePairing(input.role)),

  users: ownerProcedure.query(() => getTelegramService().users()),
  setUserRole: ownerProcedure.input(z.object({ userId: z.string().min(1).max(40), role })).mutation(({ input }) => ({ ok: getTelegramService().setUserRole(input.userId, input.role) })),
  removeUser: ownerProcedure.input(z.object({ userId: z.string().min(1).max(40) })).mutation(({ input }) => ({ ok: getTelegramService().removeUser(input.userId) })),

  chats: ownerProcedure.query(() => getTelegramService().chats()),
  setChatAllowed: ownerProcedure.input(z.object({ chatKey: z.string().min(1).max(60), allowed: z.boolean() })).mutation(({ input }) => ({ ok: getTelegramService().setChatAllowed(input.chatKey, input.allowed) })),
  setChatMode: ownerProcedure.input(z.object({ chatKey: z.string().min(1).max(60), mode: z.enum(["mention", "all"]) })).mutation(({ input }) => ({ ok: getTelegramService().setChatMode(input.chatKey, input.mode) })),
  targets: ownerProcedure.query(() => guarded(() => getTelegramService().targets())),
  setBinding: ownerProcedure
    .input(z.object({ chatKey: z.string().min(1).max(60), kind: z.enum(["hub", "project", "agent"]).nullable(), targetId: z.string().min(1).max(200).nullable() }))
    .mutation(({ input }) => guarded(async () => { await getTelegramService().setBinding(input.chatKey, input.kind, input.targetId); return { ok: true as const } })),

  /** The chat page's «Ответы в Telegram» switch: whether the bot is on (else the switch is hidden) and whether this chat mirrors its answers. */
  mirror: ownerProcedure.input(z.object({ chatId: z.string().min(1).max(100) })).query(({ input }) => getTelegramService().mirrorState(input.chatId)),
  setMirror: ownerProcedure.input(z.object({ chatId: z.string().min(1).max(100), enabled: z.boolean() })).mutation(({ input }) => getTelegramService().setMirror(input.chatId, input.enabled)),

  audit: ownerProcedure.input(z.object({ limit: z.number().int().min(1).max(200).default(50) }).optional()).query(({ input }) => getTelegramService().audit(input?.limit ?? 50)),
})
