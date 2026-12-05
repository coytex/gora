/** The `structure` tool for service-job helpers: the role the chat's main agent has (a plain chat gets the task role). */
import { getProjectChat, getTaskByChat } from "../project-orchestrator/repository"
import type { ServiceJobToolProvider } from "../service-jobs/tools"
import { buildStructureGuideForCwd } from "./guide"
import { structureAcpTools, structureMcpTools } from "./tool-registration"
import type { StructureRole } from "./tool-definitions"

function roleOf(chatId: string): StructureRole {
  try {
    if (getProjectChat(chatId)) return "orchestrator"
    if (getTaskByChat(chatId)) return "task"
  } catch { /* a chat the registry cannot read gets the narrower role */ }
  return "task"
}

export const structureServiceJobTools: ServiceJobToolProvider = {
  mcp: (tool, context) => structureMcpTools(tool, context, roleOf(context.chatId)),
  acp: (context) => structureAcpTools(context, roleOf(context.chatId)),
  guide: (cwd) => buildStructureGuideForCwd(cwd),
}
