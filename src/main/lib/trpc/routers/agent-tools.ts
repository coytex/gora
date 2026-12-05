import { TRPCError } from "@trpc/server"
import { z } from "zod"
import { desktopLocalProcedure, publicProcedure, router, type Context } from "../index"
import type { AgentToolsController } from "../../agent-tools/controller"
import { getMacAgentTools, getServerAgentTools } from "../../agent-tools/registry-instances"
import { AgentToolError } from "../../agent-tools/types"
import { tm } from "../../i18n"

const toolInput = z.object({ id: z.string().min(1).max(64) }).strict()
const autoInput = z.object({ id: z.string().min(1).max(64), auto: z.boolean() }).strict()

async function view(controller: AgentToolsController) {
  const statuses = await controller.statusAll()
  return controller.list().map((tool, index) => ({ id: tool.id, name: tool.name, homepage: tool.homepage, status: statuses[index]! }))
}

/** Unknown ids become a plain BAD_REQUEST; any other failure is reported without its raw text (it may carry a path). */
async function guarded<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action()
  } catch (error) {
    throw new TRPCError({ code: "BAD_REQUEST", message: error instanceof AgentToolError ? error.message : tm("srvConnection.macExecutorLocal.changeFailed") })
  }
}

/**
 * The default agent tools of the machine the agents run on (the server; this
 * Mac when the desktop runs by itself). Reads are for the settings card;
 * every write is owner-only (device-role-map). Installs start in the
 * background: the answer is the status at once and the card polls.
 */
export function createAgentToolsRouter(controller: () => AgentToolsController = getServerAgentTools) {
  return router({
    status: publicProcedure.query(() => view(controller())),
    setAuto: publicProcedure.input(autoInput).mutation(({ input }) => guarded(() => controller().setAuto(input.id, input.auto))),
    update: publicProcedure.input(toolInput).mutation(({ input }) => guarded(() => controller().update(input.id))),
    remove: publicProcedure.input(toolInput).mutation(({ input }) => guarded(() => controller().remove(input.id))),
  })
}

function ownerRenderer(ctx: Context): AgentToolsController {
  if (ctx.identity.kind !== "local-renderer" || ctx.identity.windowId === null) throw new TRPCError({ code: "FORBIDDEN", message: tm("srvConnection.macExecutorLocal.windowOnly") })
  const controller = getMacAgentTools()
  if (!controller) throw new TRPCError({ code: "PRECONDITION_FAILED", message: tm("srvConnection.macExecutorLocal.unavailable") })
  return controller
}

/** The same for this Mac's own copy (desktop app only; never published by the server). */
export function createAgentToolsLocalRouter() {
  return router({
    status: desktopLocalProcedure.query(({ ctx }) => view(ownerRenderer(ctx))),
    setAuto: desktopLocalProcedure.input(autoInput).mutation(({ ctx, input }) => guarded(() => ownerRenderer(ctx).setAuto(input.id, input.auto))),
    update: desktopLocalProcedure.input(toolInput).mutation(({ ctx, input }) => guarded(() => ownerRenderer(ctx).update(input.id))),
    remove: desktopLocalProcedure.input(toolInput).mutation(({ ctx, input }) => guarded(() => ownerRenderer(ctx).remove(input.id))),
  })
}

export const agentToolsRouter = createAgentToolsRouter()
export const agentToolsLocalRouter = createAgentToolsLocalRouter()
