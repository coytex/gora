/**
 * `serviceJobs.start`: hands machine-written work to a background helper of a chat (src/main/lib/service-jobs/).
 * The one procedure features call; the job's state is read from `subagents.backgroundRuns` like any helper.
 */
import { assertDevicePath } from "../../device-file-scope"
import { startServiceJob } from "../../service-jobs"
import { viewerOf } from "../../project-visibility"
import { startServiceJobInputSchema } from "../../../../shared/service-jobs"
import { z } from "zod"
import { TRPCError } from "@trpc/server"
import { ensureProjectChat } from "../../project-orchestrator/repository"
import { assertProjectVisible } from "../../project-visibility"
import { publicProcedure, router } from "../index"

export const serviceJobsRouter = router({
  /** The project's main chat, where its service jobs are recorded (created when missing). */
  chatOf: publicProcedure.input(z.object({ projectId: z.string().min(1).max(200) }).strict()).query(({ ctx, input }) => {
    assertProjectVisible(viewerOf(ctx), input.projectId)
    try {
      return { chatId: ensureProjectChat(input.projectId).chat.id }
    } catch (error) {
      throw new TRPCError({ code: "NOT_FOUND", message: error instanceof Error ? error.message : String(error) })
    }
  }),

  start: publicProcedure.input(startServiceJobInputSchema).mutation(async ({ ctx, input }) => {
    // A restricted device may only start jobs in folders it may reach (the same check every path-taking procedure makes).
    return startServiceJob(input, { viewer: viewerOf(ctx), assertFolder: (folder) => assertDevicePath(ctx, folder) })
  }),
})
