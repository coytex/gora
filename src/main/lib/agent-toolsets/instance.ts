/**
 * The running toolset policy: kv `agent_toolsets` and the MCP policy of this profile. Light on purpose (no Студия, no chat
 * files): the engines ask it while they build a turn.
 */
import { eq } from "drizzle-orm"
import { chats, getDatabase, projects } from "../db"
import { kv } from "../db/kv"
import { builtinPolicyRef } from "../agent-mcp/builtin-policy"
import { normalizeMcpPolicy } from "../mcp-policy/policy"
import { mcpPolicyKey } from "../../../shared/mcp-policy"
import { createAgentToolsets, type AgentToolsets, type McpScopePort } from "./policy"

/** Reads and writes the MCP policy of one built-in server (`claude::__global__::<name>`). */
export const defaultMcpScopePort: McpScopePort = {
  async read(server) {
    const [{ loadMcpPolicyState }, { effectiveMcpPolicy }] = await Promise.all([import("../mcp-policy/store"), import("../mcp-policy/policy")])
    const { policies } = await loadMcpPolicyState()
    return effectiveMcpPolicy(policies, builtinPolicyRef(server))
  },
  async write(server, scope) {
    const { getMcpPolicyStore } = await import("../mcp-policy/store")
    const key = mcpPolicyKey(builtinPolicyRef(server))
    await getMcpPolicyStore().update((file) => {
      file.servers[key] = normalizeMcpPolicy({ scope: scope.scope, projects: scope.projects, auth: file.servers[key]?.auth ?? "shared" })
    })
  },
}

let instance: AgentToolsets | null = null

export function getAgentToolsets(): AgentToolsets {
  instance ??= createAgentToolsets({
    kv: { get: (key) => kv.get(key), set: (key, value) => kv.set(key, value) },
    mcp: defaultMcpScopePort,
  })
  return instance
}

/** Tests: replace (or with null, restore) the running policy. */
export function setAgentToolsetsForTests(next: AgentToolsets | null): void {
  instance = next
}

/** What a session is, for the policy: the main chat, or a project chat with its project folder. */
export function toolsetSessionOf(chatId: string): { hub: boolean; projectPath: string | null } {
  try {
    const db = getDatabase()
    const chat = db.select({ kind: chats.kind, projectId: chats.projectId, documentSpaceId: chats.documentSpaceId }).from(chats).where(eq(chats.id, chatId)).get()
    if (!chat) return { hub: false, projectPath: null }
    if (chat.kind === "hub" || chat.documentSpaceId) return { hub: true, projectPath: null }
    const project = chat.projectId ? db.select({ path: projects.path }).from(projects).where(eq(projects.id, chat.projectId)).get() : undefined
    return { hub: false, projectPath: project?.path ?? null }
  } catch {
    return { hub: false, projectPath: null }
  }
}
