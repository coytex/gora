/** The `design` tool for service-job helpers: the role the chat's main agent has (a plain chat gets the task role). */
import { getProjectChat, getTaskByChat } from "../project-orchestrator/repository"
import type { ServiceJobToolProvider } from "../service-jobs/tools"
import { designAcpTools, designMcpTools } from "./tool-registration"
import type { DesignRole } from "./tool-definitions"
import { designPluginAcpTools, designPluginMcpTools } from "./provider/design-plugin-tool"

function roleOf(chatId: string): DesignRole {
  try {
    if (getProjectChat(chatId)) return "orchestrator"
    if (getTaskByChat(chatId)) return "task"
  } catch { /* a chat the registry cannot read gets the narrower role */ }
  return "task"
}

export const designServiceJobTools: ServiceJobToolProvider = {
  mcp: (tool, context) => [...designMcpTools(tool, context, roleOf(context.chatId)), ...designPluginMcpTools(tool, context, roleOf(context.chatId))],
  acp: (context) => ({ ...designAcpTools(context, roleOf(context.chatId)), ...designPluginAcpTools(context, roleOf(context.chatId)) }),
}
