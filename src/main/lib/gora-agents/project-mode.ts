/**
 * Whether a project's main agent may use system agents. Stored in kv (like the structure mode), default off:
 * - off: no roster, `agent` of project_tasks and a system agent as Task `subagent_type` are refused;
 * - auto: the main agent picks an agent by itself when one fits;
 * - manual: only an agent the owner names in a message (a composer mention).
 */
import { kv } from "../db/kv"
import { AGENT_PROJECT_MODES, type AgentProjectMode } from "../../../shared/gora-agents"

export const DEFAULT_AGENT_PROJECT_MODE: AgentProjectMode = "off"

export const agentModeKey = (projectId: string): string => `system_agents.mode.v1:${projectId}`

export function getProjectAgentMode(projectId: string): AgentProjectMode {
  const stored = kv.getJson<{ mode?: unknown }>(agentModeKey(projectId))
  return AGENT_PROJECT_MODES.find((mode) => mode === stored?.mode) ?? DEFAULT_AGENT_PROJECT_MODE
}

export function setProjectAgentMode(projectId: string, mode: AgentProjectMode): AgentProjectMode {
  if (mode === DEFAULT_AGENT_PROJECT_MODE) kv.remove(agentModeKey(projectId))
  else kv.setJson(agentModeKey(projectId), { mode })
  return mode
}
