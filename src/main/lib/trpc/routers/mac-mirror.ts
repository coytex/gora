/**
 * `macMirror.*`: the «Зеркало Mac» (src/main/lib/mac-mirror). The approval card of a request, the registration of the copied
 * folder, and the cards of the apply back to the Mac (state, per-file conflict answers, «Отменить»). `scan` and `approve` are
 * split: their desktop halves (server-connection/split/mac-mirror.ts) read and pack the Mac folder and upload it; on the
 * server they refuse. Everything here is for the owner's own devices, never an agent token.
 */
import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { canSeeProject, viewerOf } from "../../project-visibility"
import { getMacMirror, MirrorError } from "../../mac-mirror"
import { tm } from "../../i18n"
import { publicProcedure, router, splitProcedure, type Context } from "../index"

const id = z.string().min(1).max(200)
const scan = z
  .object({
    files: z.number().int().min(0),
    bytes: z.number().min(0),
    isGitRepo: z.boolean(),
    skippedSecrets: z.array(z.string().max(1024)).max(2000),
    skippedOther: z.number().int().min(0),
  })
  .strict()

/** The owner's devices only: an agent token (the Hub's own tools included) can ask, never approve. */
const owner = publicProcedure.use(({ ctx, next }) => {
  if (ctx.identity.kind === "agent") throw new TRPCError({ code: "FORBIDDEN", message: tm("srvConnection.projects.ownerOnly") })
  return next()
})

function visible(ctx: Context, projectId: string) {
  if (!canSeeProject(viewerOf(ctx), projectId)) throw new TRPCError({ code: "NOT_FOUND", message: tm("srvMisc.preview.projectNotFound") })
}

function mirrorError(error: unknown): never {
  if (error instanceof MirrorError) {
    const code = error.code === "NOT_FOUND" ? "NOT_FOUND" : "PRECONDITION_FAILED"
    throw new TRPCError({ code, message: tm(`srvConnection.macMirror.${error.code}`) })
  }
  throw error
}

const needsServer = () => {
  throw new TRPCError({ code: "PRECONDITION_FAILED", message: tm("srvConnection.macMirror.needsServer") })
}

export const macMirrorRouter = router({
  /** The request the main chat raised (the card reads it). */
  request: owner.input(z.object({ requestId: id }).strict()).query(({ input }) => getMacMirror().requestView(input.requestId)),

  decline: owner.input(z.object({ requestId: id }).strict()).mutation(({ input }) => getMacMirror().declineRequest(input.requestId)),

  /** The desktop looked at the Mac folder: how much would be copied and which secret-like files stay. */
  recordScan: owner.input(z.object({ requestId: id, scan }).strict()).mutation(({ input }) => getMacMirror().recordScan(input.requestId, input.scan)),

  /** The owner's approval, as the desktop sends it before it uploads anything. */
  begin: owner.input(z.object({ requestId: id }).strict()).mutation(({ input }) => {
    try {
      return getMacMirror().beginRequest(input.requestId)
    } catch (error) {
      return mirrorError(error)
    }
  }),

  /** The archive is uploaded: create the project (refused without `begin`). */
  complete: owner
    .input(z.object({ requestId: id, uploadId: id, deviceId: z.string().max(256) }).strict())
    .mutation(async ({ input }) => {
      try {
        return await getMacMirror().completeRequest(input.requestId, { uploadId: input.uploadId, deviceId: input.deviceId })
      } catch (error) {
        return mirrorError(error)
      }
    }),

  completeStatus: owner.input(z.object({ requestId: id }).strict()).query(async ({ input }) => {
    try {
      return await getMacMirror().finishRequest(input.requestId)
    } catch (error) {
      return mirrorError(error)
    }
  }),

  fail: owner.input(z.object({ requestId: id, error: z.string().max(400) }).strict()).mutation(({ input }) => {
    getMacMirror().failRequest(input.requestId, input.error)
    return { ok: true as const }
  }),

  /** Desktop halves (pack and upload): the server has no Mac folder to look at. */
  scan: splitProcedure.input(z.object({ requestId: id }).strict()).mutation(needsServer),
  approve: splitProcedure.input(z.object({ requestId: id }).strict()).mutation(needsServer),

  /** Every mirror project (the sidebar's badge and the header). */
  projects: owner.query(({ ctx }) => getMacMirror().mirrorProjects().filter((p) => canSeeProject(viewerOf(ctx), p.projectId))),

  project: owner.input(z.object({ projectId: id }).strict()).query(({ ctx, input }) => {
    visible(ctx, input.projectId)
    return getMacMirror().projectView(input.projectId)
  }),

  applies: owner.input(z.object({ projectId: id }).strict()).query(({ ctx, input }) => {
    visible(ctx, input.projectId)
    return getMacMirror().applies(input.projectId)
  }),

  /** The state of the apply that carried this chat's finished work (null: none, or not a mirror project). */
  applyForChat: owner.input(z.object({ chatId: id }).strict()).query(({ input }) => getMacMirror().applyForChat(input.chatId)),

  resolve: owner
    .input(z.object({ projectId: id, sessionId: id, path: z.string().min(1).max(4096), choice: z.enum(["keep-mac", "use-agent"]) }).strict())
    .mutation(async ({ ctx, input }) => {
      visible(ctx, input.projectId)
      try {
        return await getMacMirror().resolve(input.projectId, input.sessionId, input.path, input.choice)
      } catch (error) {
        return mirrorError(error)
      }
    }),

  undo: owner.input(z.object({ projectId: id, sessionId: id }).strict()).mutation(({ ctx, input }) => {
    visible(ctx, input.projectId)
    return getMacMirror().undo(input.projectId, input.sessionId)
  }),

  retry: owner.input(z.object({ projectId: id }).strict()).mutation(({ ctx, input }) => {
    visible(ctx, input.projectId)
    return getMacMirror().retry(input.projectId)
  }),

  requestAccess: owner.input(z.object({ projectId: id }).strict()).mutation(({ ctx, input }) => {
    visible(ctx, input.projectId)
    return getMacMirror().requestAccess(input.projectId)
  }),
})
