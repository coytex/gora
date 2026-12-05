/**
 * `results.*`: «Результаты» (src/main/lib/preview-results/). `pending` says which chats need pictures now (the desktop
 * takes them and sends them back with `save`), `list` is the project's feed, `forChat` the card of one chat's preview,
 * `picture` one stored picture, `markRework` notes that «Доработать…» went to the agent. Same people as the preview.
 */
import { TRPCError } from "@trpc/server"
import { eq } from "drizzle-orm"
import { Buffer } from "node:buffer"
import { z } from "zod"
import { RESULT_MAX_PNG_BYTES, SHOT_SIZES } from "../../../../shared/preview-results"
import { assertDevicePath } from "../../device-file-scope"
import { chats, getDatabase, projects } from "../../db"
import { tm } from "../../i18n"
import { cardForChat, chatResultStates, listCards, markRework, pendingJobs, readPicture, readPictureScreen, saveCapture } from "../../preview-results"
import { autoApplyOn, setAutoApply } from "../../preview-results/apply-state"
import { hiddenCards, hideCards } from "../../waiting/hidden"
import { notifyWaitingChanged } from "../../waiting/events"
import { publicProcedure, router, type Context } from "../index"
import { canSeeProject, viewerOf } from "../../project-visibility"

const id = z.string().min(1).max(200)
const size = z.enum(["desktop", "phone"])
const box = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).strict()
const dims = z.object({ w: z.number().int().min(1).max(20_000), h: z.number().int().min(1).max(20_000) }).strict()
const regions = z
  .object({ before: z.array(box).max(10), after: z.array(box).max(10), beforeSize: dims, afterSize: dims })
  .strict()
const base64Png = z.string().max(Math.ceil((RESULT_MAX_PNG_BYTES * 4) / 3) + 8)

function projectOf(ctx: Context, projectId: string) {
  const project = getDatabase().select({ id: projects.id, path: projects.path }).from(projects).where(eq(projects.id, projectId)).get()
  // A private project is for the owner's devices (and the agent token issued inside it): `pending` and the card lists skip it.
  if (!project || !canSeeProject(viewerOf(ctx), project.id)) throw new TRPCError({ code: "NOT_FOUND", message: tm("srvMisc.preview.projectNotFound") })
  assertDevicePath(ctx, project.path)
  return project
}

function chatProject(ctx: Context, chatId: string) {
  const chat = getDatabase().select({ projectId: chats.projectId }).from(chats).where(eq(chats.id, chatId)).get()
  if (!chat) throw new TRPCError({ code: "NOT_FOUND", message: tm("srvMisc.preview.projectNotFound") })
  return projectOf(ctx, chat.projectId)
}

export const resultsRouter = router({
  /** Chats that need pictures (all projects the caller may see). */
  pending: publicProcedure.query(async ({ ctx }) => {
    const jobs = await pendingJobs()
    return jobs.filter((job) => {
      try {
        projectOf(ctx, job.projectId)
        return true
      } catch {
        return false
      }
    })
  }),

  /**
   * Who takes the «Было/Стало» pictures: `server: true` when this server has a Chromium that works and takes them itself
   * (a desktop then does nothing); false: a desktop does it, as the fallback. `autoShots` is the owner's switch.
   */
  captureMode: publicProcedure.query(async () => {
    const { autoShotsOn, serverCaptureAvailable } = await import("../../preview-results/server-capture")
    return { server: await serverCaptureAvailable(), autoShots: autoShotsOn() }
  }),
  /** The owner's switch for automatic «Было/Стало» pictures (on by default). Off: nothing takes them, a card shows without. */
  setAutoShots: publicProcedure.input(z.object({ on: z.boolean() }).strict()).mutation(async ({ ctx, input }) => {
    if (ctx.identity.kind === "internal" || ctx.identity.kind === "agent") throw new TRPCError({ code: "FORBIDDEN", message: tm("srvMisc.previewHost.windowOnly") })
    const { setAutoShots } = await import("../../preview-results/server-capture")
    return { on: setAutoShots(input.on) }
  }),

  /** The state of each chat's newest result (for the chat list), for the projects the caller may see. */
  chatStates: publicProcedure.query(({ ctx }) => {
    const allowed = new Map<string, boolean>()
    const states: Record<string, "waiting" | "accepted" | "rejected"> = {}
    for (const entry of chatResultStates()) {
      if (!allowed.has(entry.projectId)) {
        try {
          projectOf(ctx, entry.projectId)
          allowed.set(entry.projectId, true)
        } catch {
          allowed.set(entry.projectId, false)
        }
      }
      if (allowed.get(entry.projectId)) states[entry.chatId] = entry.state
    }
    return states
  }),

  list: publicProcedure.input(z.object({ projectId: id }).strict()).query(async ({ ctx, input }) => {
    projectOf(ctx, input.projectId)
    const result = await listCards(input.projectId)
    const skipped = hiddenCards()
    return skipped.size === 0 ? result : { ...result, cards: result.cards.filter((card) => !skipped.has(card.id)) }
  }),

  /** «Скрыть старые»: these waiting cards leave the lists; nothing is accepted or rejected, the chats keep their changes. */
  hideCards: publicProcedure.input(z.object({ projectId: id, cardIds: z.array(z.string().min(1).max(200)).min(1).max(200) }).strict()).mutation(({ ctx, input }) => {
    projectOf(ctx, input.projectId)
    const hidden = hideCards(input.cardIds)
    notifyWaitingChanged()
    return { ok: true as const, hidden }
  }),

  forChat: publicProcedure.input(z.object({ chatId: id }).strict()).query(async ({ ctx, input }) => {
    chatProject(ctx, input.chatId)
    return cardForChat(input.chatId)
  }),

  picture: publicProcedure.input(z.object({ cardId: id, kind: z.enum(["before", "after"]), size, rev: z.number().optional(), fit: z.enum(["full", "screen"]).optional() }).strict()).query(async ({ input }) => {
    return { url: input.fit === "screen" ? await readPictureScreen(input.cardId, input.kind, input.size) : await readPicture(input.cardId, input.kind, input.size) }
  }),

  save: publicProcedure
    .input(
      z
        .object({
          chatId: id,
          fingerprint: z.string().min(1).max(100),
          mainHead: z.string().max(100).nullable(),
          cardId: id.nullable(),
          failed: z.boolean(),
          shots: z.record(z.string(), base64Png),
          regions: z.record(size, regions),
        })
        .strict(),
    )
    .mutation(async ({ ctx, input }) => {
      chatProject(ctx, input.chatId)
      const shots: Record<string, Buffer> = {}
      for (const kind of ["before", "after"] as const) {
        for (const s of SHOT_SIZES) {
          const data = input.shots[`${kind}-${s}`]
          if (data) shots[`${kind}-${s}`] = Buffer.from(data, "base64")
        }
      }
      return saveCapture({ chatId: input.chatId, fingerprint: input.fingerprint, mainHead: input.mainHead, cardId: input.cardId, failed: input.failed, shots, regions: input.regions })
    }),

  markRework: publicProcedure.input(z.object({ cardId: id }).strict()).mutation(({ input }) => ({ ok: markRework(input.cardId) })),

  /** Does the project add finished work to the main site by itself (the default), or keep «Принять в сайт»? */
  autoApply: publicProcedure.input(z.object({ projectId: id }).strict()).query(({ ctx, input }) => {
    projectOf(ctx, input.projectId)
    return { on: autoApplyOn(input.projectId) }
  }),
  setAutoApply: publicProcedure.input(z.object({ projectId: id, on: z.boolean() }).strict()).mutation(async ({ ctx, input }) => {
    projectOf(ctx, input.projectId)
    const on = setAutoApply(input.projectId, input.on)
    ;(await import("../../preview-results")).invalidateResultCaches()
    if (on) (await import("../../preview-results/auto-apply")).kickAutoApply()
    return { on }
  }),
  /** «Отменить»: take the chat's added work back out of the main site. */
  undo: publicProcedure.input(z.object({ chatId: id }).strict()).mutation(async ({ ctx, input }) => {
    chatProject(ctx, input.chatId)
    const { undoApplied } = await import("../../preview-results/auto-apply")
    return undoApplied(input.chatId)
  }),
})
