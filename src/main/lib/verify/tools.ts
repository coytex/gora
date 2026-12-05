/** The `verify` tool for agents of every engine: the engine paths in subagents/managed-tools.ts wrap this one definition. */
import { projectIdForChat } from "../servers/scope"
import { taskArtifactsPath } from "../project-workspace/artifacts"
import { getRuntime } from "../../runtime"
import { executeVerify, VERIFY_TOOL_NAME, verifyToolDefinition } from "./service"
import { join } from "node:path"

export { VERIFY_TOOL_NAME, verifyToolDefinition }

export async function executeVerifyTool(raw: unknown, context: { parent: { chatId: string }; cwd: string; signal?: AbortSignal }): Promise<Record<string, unknown>> {
  const chatId = context.parent.chatId
  const projectId = projectIdForChat(chatId)
  const profileRoot = getRuntime().host.paths.profileRoot
  const logDir = projectId ? join(taskArtifactsPath(projectId, chatId, profileRoot), "verify") : undefined
  return executeVerify(raw, { cwd: context.cwd, chatId, projectId, profileRoot, logDir, signal: context.signal })
}
