/**
 * `preview.*`: the project ports the dock's «Превью» offers on a server target
 * (src/shared/preview-proxy.ts). `ports` lists what the project's processes
 * listen on right now plus the ports the owner added; `addPort`/`removePort`
 * edit the project's «порты превью». The `/preview/<port>` proxy opens exactly
 * these (src/main/lib/preview/preview-ports.ts).
 *
 * `runner*`: «Запустить превью» (src/main/lib/preview-runner/): start, restart,
 * stop, status, log and «Попросить ИИ» for the project's dev server. Owner and
 * «Работа с проектами» roles only (the whole group is `projects` write).
 */
import { TRPCError } from "@trpc/server"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { LOCALES } from "../../../../shared/i18n"
import { PREVIEW_MAX_PORT } from "../../../../shared/preview-proxy"
import { chats, getDatabase, projects } from "../../db"
import { assertDevicePath } from "../../device-file-scope"
import { tm } from "../../i18n"
import { getPreviewPorts, PreviewPortLimitError, PreviewPortReservedError } from "../../preview"
import { getPreviewRunner, PreviewCapError } from "../../preview-runner"
import { chatRunnerKey, chatVersionTarget, seedChatRecipe } from "../../preview-version"
import { publicProcedure, router, type Context } from "../index"

const portInput = z.number().int().min(1).max(PREVIEW_MAX_PORT)
const projectId = z.string().min(1).max(200)

function resolveProject(ctx: Context, input: { projectId?: string; chatId?: string }) {
  const db = getDatabase()
  let id = input.projectId ?? null
  if (!id && input.chatId) {
    id = db.select({ projectId: chats.projectId }).from(chats).where(eq(chats.id, input.chatId)).get()?.projectId ?? null
  }
  const project = id ? db.select({ id: projects.id, path: projects.path }).from(projects).where(eq(projects.id, id)).get() : undefined
  if (!project) throw new TRPCError({ code: "NOT_FOUND", message: tm("srvMisc.preview.projectNotFound") })
  // A restricted device sees only the projects in its scope (no-op for the owner).
  assertDevicePath(ctx, project.path)
  return project
}

/**
 * The key the preview runner runs under: a chat that works in its own copy of the project previews that copy
 * (its dev server starts in the copy's folder), every other chat the project's main folder. `main: true` asks for the
 * main site even for a chat with its own copy (the preview's «сравнить»).
 */
function runnerKey(ctx: Context, input: { projectId?: string; chatId?: string; main?: boolean }): string {
  const project = resolveProject(ctx, input)
  if (input.main || !input.chatId) return project.id
  return chatVersionTarget(input.chatId)?.worktreePath ? chatRunnerKey(input.chatId) : project.id
}

const mainFlag = z.boolean().optional()
const viewerId = z.string().min(1).max(100)

/** The cap refusal as the owner reads it. */
async function startOrExplain<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof PreviewCapError) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: tm("srvMisc.preview.runnerCapFull", { cap: error.cap }) })
    throw error
  }
}

export const previewRouter = router({
  /** The chat's project id: the preview keeps one browser session per project. */
  project: publicProcedure
    .input(z.object({ chatId: z.string().min(1).max(200) }).strict())
    .query(({ ctx, input }) => ({ projectId: resolveProject(ctx, { chatId: input.chatId }).id })),

  /** The project's ports, detected first; `supported: false` where the machine cannot be scanned (not Linux). */
  ports: publicProcedure
    .input(z.object({ projectId: projectId.optional(), chatId: z.string().min(1).max(200).optional() }).strict())
    .query(async ({ ctx, input }) => {
      const project = resolveProject(ctx, input)
      const registry = getPreviewPorts()
      return {
        projectId: project.id,
        supported: await registry.supported(),
        ports: await registry.listForProject(project.id),
      }
    }),

  addPort: publicProcedure
    .input(z.object({ projectId, port: portInput }).strict())
    .mutation(({ ctx, input }) => {
      const project = resolveProject(ctx, input)
      try {
        return { ports: getPreviewPorts().addManual(project.id, input.port) }
      } catch (error) {
        if (error instanceof PreviewPortReservedError) {
          throw new TRPCError({ code: "BAD_REQUEST", message: tm("srvMisc.preview.portReserved", { port: input.port }) })
        }
        if (error instanceof PreviewPortLimitError) throw new TRPCError({ code: "BAD_REQUEST", message: tm("srvMisc.preview.tooManyPorts") })
        throw error
      }
    }),

  removePort: publicProcedure
    .input(z.object({ projectId, port: portInput }).strict())
    .mutation(({ ctx, input }) => {
      const project = resolveProject(ctx, input)
      return { ports: getPreviewPorts().removeManual(project.id, input.port) }
    }),

  /** The project's preview runner: phase, steps, port, failure, log tail. `viewing` keeps a running preview from idling out. */
  runnerStatus: publicProcedure
    .input(z.object({ projectId: projectId.optional(), chatId: z.string().min(1).max(200).optional(), main: mainFlag, viewing: z.boolean().optional(), viewerId: viewerId.optional() }).strict())
    .query(async ({ ctx, input }) => {
      return getPreviewRunner().status(runnerKey(ctx, input), { viewing: input.viewing, viewerId: input.viewerId })
    }),

  /** The pane that pinged `runnerStatus` with this viewer id closed, hid or went to another chat: it no longer holds the preview. */
  runnerRelease: publicProcedure
    .input(z.object({ projectId: projectId.optional(), chatId: z.string().min(1).max(200).optional(), main: mainFlag, viewerId }).strict())
    .mutation(({ ctx, input }) => {
      getPreviewRunner().releaseViewer(runnerKey(ctx, input), input.viewerId)
      return { ok: true as const }
    }),

  runnerLogs: publicProcedure
    .input(z.object({ projectId: projectId.optional(), chatId: z.string().min(1).max(200).optional(), main: mainFlag, lines: z.number().int().min(1).max(500).optional() }).strict())
    .query(async ({ ctx, input }) => {
      return { lines: await getPreviewRunner().logs(runnerKey(ctx, input), input.lines ?? 200) }
    }),

  /** «Запустить превью». Returns at once; the status shows the progress. */
  runnerStart: publicProcedure
    .input(z.object({ projectId: projectId.optional(), chatId: z.string().min(1).max(200).optional(), main: mainFlag, trust: z.boolean().optional(), locale: z.enum(LOCALES).optional() }).strict())
    .mutation(async ({ ctx, input }) => {
      const key = runnerKey(ctx, input)
      await seedChatRecipe(key)
      return startOrExplain(() => getPreviewRunner().start(key, { trust: input.trust, locale: input.locale }))
    }),

  runnerRestart: publicProcedure
    .input(z.object({ projectId: projectId.optional(), chatId: z.string().min(1).max(200).optional(), main: mainFlag, trust: z.boolean().optional(), locale: z.enum(LOCALES).optional() }).strict())
    .mutation(async ({ ctx, input }) => {
      const key = runnerKey(ctx, input)
      await seedChatRecipe(key)
      return startOrExplain(() => getPreviewRunner().restart(key, { trust: input.trust, locale: input.locale }))
    }),

  runnerStop: publicProcedure
    .input(z.object({ projectId: projectId.optional(), chatId: z.string().min(1).max(200).optional() }).strict())
    .mutation(async ({ ctx, input }) => getPreviewRunner().stop(runnerKey(ctx, input))),

  /** «Попросить ИИ разобраться / починить»: the short helper run (preview tool + read access only). */
  runnerAskAi: publicProcedure
    .input(z.object({ projectId: projectId.optional(), chatId: z.string().min(1).max(200).optional(), main: mainFlag, trust: z.boolean().optional(), locale: z.enum(LOCALES).optional() }).strict())
    .mutation(async ({ ctx, input }) => getPreviewRunner().askAi(runnerKey(ctx, input), { locale: input.locale })),
})
