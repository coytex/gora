/**
 * `agentToolsets.*`: Settings → Инструменты → «Инструменты агентов» (contract: src/shared/agent-toolsets.ts). The owner's own
 * devices only: an agent token, or a device whose role is not the owner's, cannot read or change what agents may do or spend.
 */
import { TRPCError } from "@trpc/server"
import { agentToolsetsPatchSchema } from "../../../../shared/agent-toolsets"
import { tm } from "../../i18n"
import { buildAgentToolsetsOverview, realOverviewProbes } from "../../agent-toolsets/overview"
import { getAgentToolsets } from "../../agent-toolsets/instance"
import { publicProcedure, router } from "../index"

const owner = publicProcedure.use(({ ctx, next }) => {
  if (ctx.identity.kind === "agent") throw new TRPCError({ code: "FORBIDDEN", message: tm("srvConnection.projects.ownerOnly") })
  if (ctx.deviceRoleValue && ctx.deviceRoleValue.preset !== "owner") throw new TRPCError({ code: "FORBIDDEN", message: tm("srvConnection.projects.ownerOnly") })
  return next()
})

const overview = async () => buildAgentToolsetsOverview(getAgentToolsets(), await realOverviewProbes())

export const agentToolsetsRouter = router({
  overview: owner.query(overview),

  update: owner.input(agentToolsetsPatchSchema).mutation(async ({ input }) => {
    await getAgentToolsets().update(input)
    return overview()
  }),
})
