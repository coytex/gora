import { z } from "zod"
import {
  createCustomAcpAgent,
  customAcpAgentInputSchema,
  deleteCustomAcpAgent,
  listCustomAcpAgents,
  updateCustomAcpAgent,
} from "../../custom-acp-agents"
import { endpointFromArgs, toolCallingVerdict, type ToolCallingVerdict } from "../../acp-agent-capabilities"
import { customAcpTemplates } from "../../../../shared/custom-acp"
import { tm } from "../../i18n"
import { publicProcedure, router } from "../index"

/** Settings → ACP Agents: user-defined Agent Client Protocol agents. */
export const acpAgentsRouter = router({
  list: publicProcedure.query(() => listCustomAcpAgents()),

  /**
   * What each agent's model can do, asked of its endpoint (cached for hours, never stored): `chat-only`
   * means the model writes its tool calls as text, so a coding agent on it cannot run a tool.
   * `unknown` for an agent that is not pointed at an OpenAI-compatible endpoint or does not answer.
   */
  capabilities: publicProcedure.query(async (): Promise<Array<{ id: string; toolCalling: ToolCallingVerdict }>> =>
    Promise.all(listCustomAcpAgents().filter((agent) => agent.enabled).map(async (agent) => {
      const endpoint = endpointFromArgs(agent.args, agent.model)
      return { id: agent.id, toolCalling: endpoint ? await toolCallingVerdict(endpoint) : "unknown" as const }
    }))),

  templates: publicProcedure.query(() => customAcpTemplates(tm)),

  create: publicProcedure
    .input(customAcpAgentInputSchema)
    .mutation(({ input }) => createCustomAcpAgent(input)),

  update: publicProcedure
    .input(z.object({ id: z.string(), agent: customAcpAgentInputSchema }))
    .mutation(({ input }) => updateCustomAcpAgent(input.id, input.agent)),

  delete: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(({ input }) => ({ deleted: deleteCustomAcpAgent(input.id) })),
})
