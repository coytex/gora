/**
 * What the model is told about system agents: the persona block of an agent's own chat and of a task or subagent
 * that runs as an agent, the compact roster the project's main agent reads, and the directive a mention becomes.
 * All text here is for the model, not interface text.
 */
import { eq } from "drizzle-orm"
import { chats, getDatabase } from "../db"
import { createHash } from "node:crypto"
import { agentSkillsBlock } from "./skills"
import { findAgentRow, listAgents, toView } from "./store"
import { getProjectAgentMode } from "./project-mode"
import type { AgentProjectMode, GoraAgentView } from "../../../shared/gora-agents"

/** Chat kind of a direct conversation with a system agent. */
export const CHAT_KIND_AGENT = "agent"

const ROSTER_LIMIT = 16
const ROSTER_DESCRIPTION_CHARS = 180

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

// i18n-ignore: instructions for the model
/** The persona block (no skills): who the agent is and how it works. */
export function buildAgentPersonaBlock(agent: GoraAgentView, options: { direct?: boolean } = {}): string {
  const lines = [
    `# Your role: ${agent.name}`,
    `You are the Gora system agent "${agent.name}" (handle ${agent.slug}).${agent.description ? ` ${oneLine(agent.description, 400)}` : ""}`,
    options.direct
      ? "The owner talks to you directly in this chat. Stay in this role for the whole conversation. This is not a project's main chat: there is no task ledger and you do not coordinate other agents unless the owner asks."
      : "You were given this work as this role. Stay in it until you report.",
  ]
  if (agent.tools.readonly) lines.push("You are read-only: read, search and reason, but do not edit files or run commands that change anything. Put findings and proposals in your answer.")
  if (agent.specialization) lines.push(`Specialization: ${oneLine(agent.specialization, 200)}.`)
  const prompt = agent.systemPrompt.trim()
  if (prompt) lines.push("", prompt)
  return lines.join("\n")
}

/** The full block: the persona and the agent's own skills. */
export async function buildAgentBlock(agent: GoraAgentView, options: { cwd?: string | null; direct?: boolean; sharedDir?: string } = {}): Promise<string> {
  const skills = await agentSkillsBlock(agent, { cwd: options.cwd, sharedDir: options.sharedDir })
  return [buildAgentPersonaBlock(agent, { direct: options.direct }), skills].filter(Boolean).join("\n\n")
}

/** A short stable digest of a block (the persona is re-sent to a resumed ACP session when it changes). */
export function agentBlockHash(block: string): string {
  return createHash("sha256").update(block).digest("hex").slice(0, 16)
}

/** The agent behind a chat: its own chat (`kind = "agent"`) or a task chat run as an agent (`chats.agent_id`). */
export function chatAgentId(chatId: string): string | null {
  const row = getDatabase().select({ agentId: chats.agentId }).from(chats).where(eq(chats.id, chatId)).get()
  return row?.agentId ?? null
}

export function isAgentChat(chatId: string): boolean {
  const row = getDatabase().select({ kind: chats.kind, agentId: chats.agentId }).from(chats).where(eq(chats.id, chatId)).get()
  return row?.kind === CHAT_KIND_AGENT && !!row.agentId
}

/**
 * The persona context of a chat: an agent's own chat, or a task chat created for an agent. "" for other chats.
 * An archived agent still speaks in the chats it already has.
 */
export async function buildAgentChatContext(chatId: string, options: { cwd?: string | null } = {}): Promise<string> {
  const db = getDatabase()
  let chat: { kind: string; agentId: string | null; worktreePath: string | null } | undefined
  try {
    chat = db.select({ kind: chats.kind, agentId: chats.agentId, worktreePath: chats.worktreePath }).from(chats).where(eq(chats.id, chatId)).get()
  } catch {
    return ""
  }
  if (!chat?.agentId) return ""
  const row = findAgentRow(chat.agentId)
  if (!row) return ""
  return buildAgentBlock(toView(row), { cwd: options.cwd ?? chat.worktreePath, direct: chat.kind === CHAT_KIND_AGENT })
}

// i18n-ignore: instructions for the model
/**
 * «# System agents» for the project's main agent, by the project's mode: nothing when off; the roster and a
 * rule to choose by itself when auto; the roster and a rule to use one only when the owner names it when manual.
 */
export function buildAgentRoster(projectId: string, mode?: AgentProjectMode): string {
  let agents: GoraAgentView[]
  try {
    mode ??= getProjectAgentMode(projectId)
    if (mode === "off") return ""
    agents = listAgents().slice(0, ROSTER_LIMIT)
  } catch {
    // No agents table or key/value store (an old or partial profile): the main agent simply gets no roster.
    return ""
  }
  if (!agents.length) return ""
  const rule = mode === "auto"
    ? "When a piece of work fits one of these roles, give it to that agent on purpose instead of a plain model: `project_tasks create` with `agent: <slug>` (its engine, model and effort are the defaults; pass provider/model/effort only to override), or the Task tool with `subagent_type: <slug>`. Work that fits no role stays on a plain model."
    : "Use a system agent only when the owner names one in a message (a mention `@[sysagent:<slug>]` becomes a directive in that message). Then delegate with `project_tasks create` and `agent: <slug>`, or the Task tool with `subagent_type: <slug>`. Do not choose these agents on your own."
  const lines = agents.map((agent) => {
    const bits = [oneLine(agent.description, ROSTER_DESCRIPTION_CHARS)]
    if (agent.specialization) bits.push(`specialization: ${oneLine(agent.specialization, 80)}`)
    if (agent.engine) bits.push(`engine: ${agent.engine}${agent.model ? `/${agent.model}` : ""}${agent.effort ? ` effort ${agent.effort}` : ""}`)
    if (agent.skills.length) bits.push(`skills: ${agent.skills.slice(0, 6).join(", ")}`)
    if (agent.tools.readonly) bits.push("read-only")
    return `- ${agent.slug} (${agent.name}): ${bits.filter(Boolean).join("; ")}`
  })
  return `# System agents\nThe owner's own agents: roles with their own prompt, skills and model. ${rule}\n${lines.join("\n")}`
}

// i18n-ignore: instructions for the model
/** What a mention of system agents in the owner's message becomes for the model. */
export function agentMentionDirective(agents: ReadonlyArray<Pick<GoraAgentView, "slug" | "name">>, options: { mode: AgentProjectMode | "chat"; hub?: boolean }): string {
  if (!agents.length) return ""
  const names = agents.map((agent) => `${agent.name} (${agent.slug})`).join(", ")
  if (options.mode === "off") {
    return `The owner mentioned the system agent(s) ${names}, but system agents are switched off in this project. Tell the owner to turn them on in the project settings; do not pretend to delegate.`
  }
  if (options.hub) {
    return `The owner asked for the system agent(s) ${names}. Delegate the work to them: use project_manager with \`agent: <slug>\` for a project task, or open the agent's chat for a conversation.`
  }
  if (options.mode === "chat") return `The owner mentioned the system agent(s) ${names}. Treat it as a request about that role.`
  return `The owner asked you to use the system agent(s) ${names}. Delegate the relevant work to them: \`project_tasks create\` with \`agent: <slug>\` (or the Task tool with \`subagent_type: <slug>\`), instead of doing it yourself.`
}
