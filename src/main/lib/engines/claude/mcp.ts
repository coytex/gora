/**
 * The MCP servers of one Claude turn: the user's configured servers (config.ts),
 * the built-in browser/UI tooling, managed delegation (mandatory), the hub
 * life server for hub/document chats and the project orchestration server.
 * User-configured servers win on name clashes with the built-ins.
 */
import { applyBuiltinMcpPolicyRecord } from "../../agent-mcp/builtin-policy"
import { getBuiltinMcpServersRecord } from "../../agent-mcp/builtin-servers"
import { isLockedTurn, LOCKED_UNSUPPORTED_MESSAGE } from "../../life/locked-turn"
import { createGoraLifeMcpServer } from "../../life/mcp-server"
import { createLogger } from "../../log"
import { createProjectMcpServer, PROJECT_MCP_SERVER_NAME } from "../../project-orchestrator/tools"
import type { EngineTurn } from "../../runs/engine"
import { createManagedClaudeMcpServer, MANAGED_SUBAGENT_MCP_SERVER_NAME } from "../../subagents/managed-tools"
import { resolveUserMcpServers } from "./config"
import { hubClaudeMcpServers } from "../../gora-plugins/hub/expose"
import { resolveProjectPathFromWorktree } from "../../claude-config"
import { isPrivateSession } from "../acp/codex-docker-mode"
import { filterBuiltinMcpForAgent } from "../../gora-agents/tools"
import type { ClaudeTurnInput, PreparedClaudeTurn } from "./adapter"

const log = createLogger("claude-mcp")

export interface ClaudeTurnMcp {
  mcpServers: Record<string, any>
  /** The hub life server alone (a locked phone gets nothing else). */
  lifeMcp: unknown | null
}

export async function resolveClaudeTurnMcpServers(turn: EngineTurn<ClaudeTurnInput, PreparedClaudeTurn>, resolvedModel: string | undefined): Promise<ClaudeTurnMcp> {
  const { input, run, scope } = turn
  const hubChat = scope.hub || scope.document
  const abortController = run.abortController
  const lookupPath = input.projectPath || scope.cwd

  const userServers = await resolveUserMcpServers(lookupPath)
  const allBuiltin = getBuiltinMcpServersRecord(input.subChatId, { cwd: scope.cwd })
  // Hub chats are the life assistant: no Blender (HUB_EXCLUDED_BUILTINS), the rest unless the owner turned it off for the main chat.
  // Elsewhere Gora's policy decides (default: every project).
  // A system agent's own toolset list narrows what the policy leaves on.
  const builtin = filterBuiltinMcpForAgent(await applyBuiltinMcpPolicyRecord(allBuiltin, hubChat ? null : lookupPath, { hub: hubChat }), hubChat ? null : input.chatId)
  let mcpServers: Record<string, any> = { ...builtin, ...userServers }

  // Managed delegation is mandatory: initialization errors fail this turn,
  // rather than silently reopening the SDK's native Task path.
  const managedSubagents = await createManagedClaudeMcpServer({
    parent: { runId: run.runId, subChatId: input.subChatId, chatId: input.chatId },
    provider: "claude-code",
    model: resolvedModel,
    cwd: scope.cwd,
    mode: input.mode,
    signal: abortController.signal,
    noPreview: hubChat,
  })
  mcpServers = { ...mcpServers, [MANAGED_SUBAGENT_MCP_SERVER_NAME]: managedSubagents }

  let lifeMcp: unknown | null = null
  if (hubChat) {
    // Hub-only in-process life MCP (notes / diary / habits …).
    try {
      lifeMcp = await createGoraLifeMcpServer({
        sourceChatId: input.chatId,
        subChatId: input.subChatId,
        deviceContext: input.deviceContext,
        runId: run.runId,
        requestId: `${input.subChatId}:${run.runId}`,
        documentContext: input.documentContext,
        engine: "claude",
      })
      mcpServers = { ...mcpServers, "gora-life": lifeMcp }
      log.debug("injected gora-life MCP for the hub chat")
    } catch (error) {
      log.error("failed to create gora-life MCP:", error)
    }
  } else {
    // Project orchestration: project_tasks in project chats, task_report in task chats.
    try {
      const projectMcp = await createProjectMcpServer({ chatId: input.chatId, subChatId: input.subChatId, runId: run.runId })
      if (projectMcp) mcpServers = { ...mcpServers, [PROJECT_MCP_SERVER_NAME]: projectMcp }
    } catch (error) {
      log.error("failed to create gora-project MCP:", error)
    }
  }
  // The tools of the plugins' remote servers: one in-process server per plugin, so no credential or token is in this run's config.
  if (!hubChat && input.mode !== "plan" && !isLockedTurn(input.deviceContext) && !isPrivateSession(scope.cwd, input.chatId)) {
    try {
      mcpServers = { ...(await hubClaudeMcpServers({ projectPath: resolveProjectPathFromWorktree(scope.cwd) || lookupPath, signal: abortController.signal })), ...mcpServers }
    } catch (error) {
      log.error("failed to create the plugin servers:", error)
    }
  }
  if (isLockedTurn(input.deviceContext) && (!hubChat || turn.documentPrompt || !lifeMcp)) throw new Error(LOCKED_UNSUPPORTED_MESSAGE)
  log.debug(`mcp servers: ${Object.keys(mcpServers).join(", ") || "(none)"}`)
  return { mcpServers, lifeMcp }
}
