/**
 * Giving work to a system agent: project tasks (`project_tasks create agent=…`) and subagents (Task
 * `subagent_type`). One place decides whether the project allows it, which agent is meant and what its
 * engine, model, effort and read-only flag default to; anything the caller names itself wins.
 */
import { eq } from "drizzle-orm"
import { chats, getDatabase } from "../db"
import { tm } from "../i18n"
import type { AgentProjectMode, GoraAgentView } from "../../../shared/gora-agents"
import { getProjectAgentMode } from "./project-mode"
import { findAgentRow, listAgents, toView } from "./store"

export type AgentResolution = { ok: true; agent: GoraAgentView } | { ok: false; error: string }

/**
 * The agent a task or subagent is given to. Off projects refuse (a clear message); in `manual` projects the
 * main agent is told to use agents only on the owner's word, which the prompt asks and the code cannot check.
 */
export function resolveTaskAgent(ref: string, projectId: string | null, mode: AgentProjectMode = projectId ? getProjectAgentMode(projectId) : "off"): AgentResolution {
  if (mode === "off") return { ok: false, error: tm("goraAgents.errors.off") }
  const row = findAgentRow(ref)
  if (!row || row.archivedAt) {
    const available = listAgents().map((agent) => agent.slug).join(", ")
    return { ok: false, error: tm("goraAgents.errors.unknownAgentList", { agent: ref, available: available || "-" }) }
  }
  return { ok: true, agent: toView(row) }
}

export interface EngineChoice {
  provider?: string
  model?: string
  effort?: string
  mode?: "plan" | "agent"
}

/**
 * The agent's engine, model and effort as defaults. A named provider means the caller chose the engine, so the
 * agent's model and effort (which belong to its own engine) are not carried over.
 */
export function applyAgentDefaults<T extends EngineChoice>(spec: T, agent: Pick<GoraAgentView, "engine" | "model" | "effort" | "tools">): T {
  const own = !spec.provider && !!agent.engine
  return {
    ...spec,
    ...(own ? { provider: agent.engine! } : {}),
    ...(own && !spec.model && agent.model ? { model: agent.model } : {}),
    ...(own && !spec.effort && agent.effort ? { effort: agent.effort } : {}),
    ...(!spec.mode && agent.tools.readonly ? { mode: "plan" as const } : {}),
  }
}

/** Chat kinds that have no project of their own: system agents are always available to them. */
const PROJECTLESS_CHAT_KINDS = new Set(["hub", "agent", "document"])

/** Whether the chat (a parent of a subagent) may use system agents: projects follow their setting, the Home chat and agent chats may. */
export function delegationModeForChat(chatId: string): AgentProjectMode {
  try {
    const chat = getDatabase().select({ kind: chats.kind, projectId: chats.projectId }).from(chats).where(eq(chats.id, chatId)).get()
    if (!chat) return "off"
    if (PROJECTLESS_CHAT_KINDS.has(chat.kind)) return "auto"
    return getProjectAgentMode(chat.projectId)
  } catch {
    return "off"
  }
}

export type SubagentAgentResolution = { agent: GoraAgentView } | { error: string } | null

/**
 * Task `subagent_type` that names a system agent. null = not a system agent (the file agent types and the
 * built-ins go on as before); `{ error }` = it is one, but this chat may not use it.
 */
export function resolveSubagentAgent(type: string, parentChatId: string): SubagentAgentResolution {
  const row = findAgentRow(type)
  if (!row || row.archivedAt) return null
  const resolved = resolveTaskAgent(row.id, null, delegationModeForChat(parentChatId))
  return resolved.ok ? { agent: resolved.agent } : { error: resolved.error }
}

export interface SystemAgentType {
  name: string
  description: string
  source: "system-agent"
  engine: string | null
  model: string | null
  effort: string | null
  specialization: string | null
  skills: string[]
  readonly: boolean
}

/** The system agents the Task tool and `subagent_catalog` offer to this chat (none while its project has them off). */
export function systemAgentTypes(parentChatId: string): SystemAgentType[] {
  if (delegationModeForChat(parentChatId) === "off") return []
  return listAgents().map((agent) => ({
    name: agent.slug,
    description: agent.description,
    source: "system-agent" as const,
    engine: agent.engine,
    model: agent.model,
    effort: agent.effort,
    specialization: agent.specialization,
    skills: agent.skills,
    readonly: agent.tools.readonly === true,
  }))
}
