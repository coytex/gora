/**
 * MCP servers Gora itself adds to a Claude Code turn (in-process, not from any
 * config file): managed delegation in every turn, project orchestration in
 * project and task chats. They are listed in Settings → MCP so the servers a
 * chat reports (its session-init) can be traced to where they come from.
 */
export const GORA_SUBAGENTS_MCP_SERVER = "gora-subagents"
export const GORA_PROJECT_MCP_SERVER = "gora-project"

export type GoraTurnMcpServer = {
  name: string
  /** When Gora adds it: every Claude turn, or project and task chats only. */
  scope: "every-turn" | "project-chats"
}

export const GORA_TURN_MCP_SERVERS: readonly GoraTurnMcpServer[] = [
  { name: GORA_SUBAGENTS_MCP_SERVER, scope: "every-turn" },
  { name: GORA_PROJECT_MCP_SERVER, scope: "project-chats" },
]
