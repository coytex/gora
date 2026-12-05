/**
 * `goalBoard.*`: «Цель» (src/main/lib/goal-board/). `get` is the live board, `start` / `recheck` mark the board as
 * being inspected (the desktop then sends the main chat the inspection request), `answer` puts the questionnaire's
 * answers into the passport, `launch` starts every item as a project task.
 */
import { TRPCError } from "@trpc/server"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { GOAL_TEXT_MAX } from "../../../../shared/goal-board"
import { assertDevicePath } from "../../device-file-scope"
import { getDatabase, projects } from "../../db"
import { tm } from "../../i18n"
import { answerQuestions, loadBoard, startGoal, startRecheck } from "../../goal-board/store"
import { launchGoal } from "../../goal-board/launch"
import { boardView } from "../../goal-board/view"
import { ensureProjectChat } from "../../project-orchestrator/repository"
import { publicProcedure, router, type Context } from "../index"

const projectId = z.string().min(1).max(200)

function projectOf(ctx: Context, id: string) {
  const project = getDatabase().select({ id: projects.id, path: projects.path }).from(projects).where(eq(projects.id, id)).get()
  if (!project) throw new TRPCError({ code: "NOT_FOUND", message: tm("srvMisc.preview.projectNotFound") })
  assertDevicePath(ctx, project.path)
  return project
}

export const goalBoardRouter = router({
  get: publicProcedure.input(z.object({ projectId }).strict()).query(async ({ ctx, input }) => {
    projectOf(ctx, input.projectId)
    return boardView(input.projectId)
  }),

  start: publicProcedure.input(z.object({ projectId, goal: z.string().min(1).max(GOAL_TEXT_MAX) }).strict()).mutation(({ ctx, input }) => {
    projectOf(ctx, input.projectId)
    const { chat, subChat } = ensureProjectChat(input.projectId)
    startGoal(input.projectId, chat.id, input.goal)
    return { chatId: chat.id, subChatId: subChat.id, goal: loadBoard(input.projectId).goal }
  }),

  recheck: publicProcedure.input(z.object({ projectId }).strict()).mutation(({ ctx, input }) => {
    projectOf(ctx, input.projectId)
    const { chat, subChat } = ensureProjectChat(input.projectId)
    const board = startRecheck(input.projectId, chat.id)
    return { chatId: chat.id, subChatId: subChat.id, goal: board.goal }
  }),

  answer: publicProcedure.input(z.object({ projectId, answers: z.record(z.string().max(100), z.string().max(500)) }).strict()).mutation(({ ctx, input }) => {
    projectOf(ctx, input.projectId)
    return { saved: answerQuestions(input.projectId, input.answers) }
  }),

  launch: publicProcedure.input(z.object({ projectId }).strict()).mutation(async ({ ctx, input }) => {
    projectOf(ctx, input.projectId)
    return launchGoal(input.projectId)
  }),
})
