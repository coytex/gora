/**
 * `whatsappBusiness.*`: the settings of WhatsApp Business chat automation (the Cloud API connection, the answering
 * agent, who it answers, what is stored). Owner only. Secrets go in and never come out: the screen gets whether each is
 * set and its fingerprint; the verify token is returned once, when it is created.
 */
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { WA_SECRETS } from "../../business/channels/whatsapp/config"
import { WaServiceError } from "../../business/channels/whatsapp/service"
import { whatsappSettingsPatchSchema } from "../../business/core/settings"
import { getTelegramService } from "../../telegram/service"
import { publicProcedure, router } from "../index"

const ownerProcedure = publicProcedure.use(({ ctx, next }) => {
  if (ctx.identity.kind === "agent") throw new TRPCError({ code: "FORBIDDEN", message: "WhatsApp settings are for the owner." })
  return next()
})

function guarded<T>(work: () => T): T {
  try { return work() } catch (error) {
    if (error instanceof WaServiceError) throw new TRPCError({ code: error.code === "not_found" ? "NOT_FOUND" : "BAD_REQUEST", message: error.message })
    throw error
  }
}

const wa = () => getTelegramService().whatsapp
const secretName = z.enum(WA_SECRETS)
const customerId = z.string().regex(/^[A-Za-z0-9._-]{1,160}$/)

export const whatsappBusinessRouter = router({
  overview: ownerProcedure.query(() => wa().overview()),
  saveConfig: ownerProcedure
    .input(z.object({ phoneNumberId: z.string().max(40), wabaId: z.string().max(40), publicBaseUrl: z.string().max(300), apiVersion: z.string().max(12), template: z.object({ name: z.string().max(200), language: z.string().max(12) }).nullable() }).partial())
    .mutation(({ input }) => guarded(() => { wa().saveConfig(input); return { ok: true as const } })),
  setSecret: ownerProcedure
    .input(z.object({ name: secretName, value: z.string().min(1).max(2000) }))
    .mutation(({ input }) => guarded(() => ({ ok: true as const, fingerprint: wa().setSecret(input.name, input.value).fingerprint }))),
  clearSecret: ownerProcedure.input(z.object({ name: secretName })).mutation(({ input }) => guarded(() => { wa().clearSecret(input.name); return { ok: true as const } })),
  generateVerifyToken: ownerProcedure.mutation(() => ({ token: wa().generateVerifyToken() })),
  check: ownerProcedure.mutation(() => wa().check()),
  updateSettings: ownerProcedure.input(z.object({ patch: whatsappSettingsPatchSchema })).mutation(({ input }) => guarded(() => wa().updateSettings(input.patch))),
  chats: ownerProcedure.query(() => wa().chats()),
  setChatBlocked: ownerProcedure.input(z.object({ customerId, blocked: z.boolean() })).mutation(({ input }) => { wa().setChatBlocked(input.customerId, input.blocked); return { ok: true as const } }),
  clearPause: ownerProcedure.input(z.object({ customerId })).mutation(({ input }) => { wa().clearPause(input.customerId); return { ok: true as const } }),
  purge: ownerProcedure.mutation(() => { wa().purge(); return { ok: true as const } }),
  drafts: ownerProcedure.query(() => wa().drafts()),
  approveDraft: ownerProcedure.input(z.object({ id: z.number().int() })).mutation(async ({ input }) => ({ outcome: await wa().approveDraft(input.id) })),
  rejectDraft: ownerProcedure.input(z.object({ id: z.number().int() })).mutation(({ input }) => ({ ok: wa().rejectDraft(input.id) })),
})
