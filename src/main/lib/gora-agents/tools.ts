/**
 * Per-agent tool limits. An agent's `tools.toolsets` is an allow-list intersected with the owner's global policy
 * (it can only narrow what is on, never turn on what the owner turned off); `tools.readonly` makes the agent's
 * chats and tasks start in plan mode. No agent behind a chat, or no list: no extra limit.
 */
import { eq } from "drizzle-orm"
import { chats, getDatabase } from "../db"
import { AGENT_TOOLSETS, type AgentToolsetId } from "../../../shared/agent-toolsets"
import { findAgentRow, toView } from "./store"
import type { AgentTools } from "../../../shared/gora-agents"

/** The tool limits of the agent a chat runs as; null when it runs as no agent. */
export function agentToolsForChat(chatId: string | undefined | null): AgentTools | null {
  if (!chatId) return null
  try {
    const agentId = getDatabase().select({ agentId: chats.agentId }).from(chats).where(eq(chats.id, chatId)).get()?.agentId
    if (!agentId) return null
    const row = findAgentRow(agentId)
    return row ? toView(row).tools : null
  } catch {
    return null
  }
}

/** Toolsets the chat's agent allows; null = every toolset the owner's policy allows. */
export function agentToolsetAllowList(chatId: string | undefined | null): ReadonlySet<AgentToolsetId> | null {
  const tools = agentToolsForChat(chatId)
  return tools?.toolsets ? new Set(tools.toolsets) : null
}

/** Keeps the built-in MCP servers whose toolset the chat's agent allows (servers that belong to no toolset stay). */
export function filterBuiltinMcpForAgent<T extends Record<string, unknown>>(servers: T, chatId: string | undefined | null): T {
  const allow = agentToolsetAllowList(chatId)
  if (!allow) return servers
  const governed = new Map<string, AgentToolsetId>()
  for (const spec of Object.values(AGENT_TOOLSETS)) for (const server of spec.mcpServers) governed.set(server, spec.id)
  return Object.fromEntries(Object.entries(servers).filter(([name]) => {
    const toolset = governed.get(name)
    return !toolset || allow.has(toolset)
  })) as T
}
