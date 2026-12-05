/**
 * `passport.*`: «Паспорт» проекта (src/main/lib/passport/). `get` / `save` are the page of facts, `resolve` is the owner's
 * decision on one made-up item of a result card (Подтвердить / Заменить / Оставить как есть), `answerNeed` and `stubNeed`
 * answer the question cards agents raise. The agent is told by the desktop (it sends the chat one line), not from here.
 */
import { TRPCError } from "@trpc/server"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { PASSPORT_FIELDS, PASSPORT_FIELD_MAX } from "../../../../shared/passport"
import { assertDevicePath } from "../../device-file-scope"
import { getDatabase, projects } from "../../db"
import { tm } from "../../i18n"
import { answerNeed, getPassport, projectOfChat, resolveItem, savePassport, stubNeed } from "../../passport"
import { getJson } from "../../db/kv"
import { publicProcedure, router, type Context } from "../index"
import { canSeeProject, viewerOf } from "../../project-visibility"

const id = z.string().min(1).max(200)

function projectOf(ctx: Context, projectId: string) {
  const project = getDatabase().select({ id: projects.id, path: projects.path }).from(projects).where(eq(projects.id, projectId)).get()
  // A private project is for the owner's devices (and the agent token issued inside it): `pending` and the card lists skip it.
  if (!project || !canSeeProject(viewerOf(ctx), project.id)) throw new TRPCError({ code: "NOT_FOUND", message: tm("srvMisc.preview.projectNotFound") })
  assertDevicePath(ctx, project.path)
  return project
}

function chatProject(ctx: Context, chatId: string) {
  const projectId = projectOfChat(chatId)
  if (!projectId) throw new TRPCError({ code: "NOT_FOUND", message: tm("srvMisc.preview.projectNotFound") })
  return projectOf(ctx, projectId)
}

const kinds = z.enum(["phone", "email", "link", "handle", "address", "year", "price", "name", "other"])
const fields = Object.fromEntries(PASSPORT_FIELDS.map((field) => [field, z.string().max(PASSPORT_FIELD_MAX).optional()])) as Record<(typeof PASSPORT_FIELDS)[number], z.ZodOptional<z.ZodString>>

export const passportRouter = router({
  get: publicProcedure.input(z.object({ projectId: id }).strict()).query(({ ctx, input }) => {
    projectOf(ctx, input.projectId)
    return getPassport(input.projectId)
  }),

  save: publicProcedure.input(z.object({ projectId: id, fields: z.object(fields).strict() }).strict()).mutation(({ ctx, input }) => {
    projectOf(ctx, input.projectId)
    return savePassport(input.projectId, input.fields)
  }),

  resolve: publicProcedure
    .input(
      z
        .object({
          chatId: id,
          item: z.object({ key: z.string().min(1).max(300), kind: kinds, value: z.string().max(500), label: z.string().max(200).optional(), needId: z.string().max(64).optional() }).strict(),
          action: z.enum(["confirm", "replace", "keep"]),
          replacement: z.string().max(500).optional(),
        })
        .strict(),
    )
    .mutation(({ ctx, input }) => {
      chatProject(ctx, input.chatId)
      return { ok: resolveItem(input) !== null }
    }),

  answerNeed: publicProcedure.input(z.object({ needId: id, value: z.string().min(1).max(500) }).strict()).mutation(({ ctx, input }) => {
    const need = findNeed(input.needId)
    if (!need) throw new TRPCError({ code: "NOT_FOUND", message: tm("srvMisc.preview.projectNotFound") })
    projectOf(ctx, need.projectId)
    const answered = answerNeed(input.needId, input.value)
    return answered ? { ok: true as const, chatId: answered.need.chatId, what: answered.need.what, placeholder: answered.need.placeholder, where: answered.need.where, answer: answered.need.answer ?? "" } : { ok: false as const }
  }),

  stubNeed: publicProcedure.input(z.object({ needId: id }).strict()).mutation(({ ctx, input }) => {
    const need = findNeed(input.needId)
    if (!need) throw new TRPCError({ code: "NOT_FOUND", message: tm("srvMisc.preview.projectNotFound") })
    projectOf(ctx, need.projectId)
    return { ok: stubNeed(input.needId) }
  }),
})

function findNeed(needId: string) {
  const all = getJson<Record<string, { projectId: string }>>("passport.needs") ?? {}
  return all[needId] ?? null
}
