/**
 * Gora's system agents: a role with its own prompt, skills, engine/model/effort and tools. The contract between
 * main and the renderer (main/lib/gora-agents, the `goraAgents` tRPC router).
 */
import { z } from "zod"
import { agentToolsetIdSchema } from "./agent-toolsets"

/** kebab-case handle: mention `@[sysagent:<slug>]`, `agent` of project_tasks, Task `subagent_type`. */
export const AGENT_SLUG_RE = /^[a-z][a-z0-9-]{1,39}$/
export const agentSlugSchema = z.string().regex(AGENT_SLUG_RE)

/** Icons an agent can wear: names of Gora's own icon set (renderer/icons/gora), all distinct from the sidebar's. */
export const AGENT_ICON_IDS = [
  "Bot", "Brain", "Network", "ShieldCheck", "ClipboardCheck", "BookOpen", "Bug", "Lightbulb", "Rocket", "Target",
  "Flame", "Wrench", "Code", "Database", "Scale", "Gavel", "Workflow", "Sparkles", "Zap", "Sprout", "Globe", "Cpu",
] as const
export type AgentIconId = (typeof AGENT_ICON_IDS)[number]
export const DEFAULT_AGENT_ICON: AgentIconId = "Bot"

/** Mention type of a system agent in the composer: `@[sysagent:<slug>]`. */
export const SYSAGENT_MENTION_TYPE = "sysagent"

export const agentToolsSchema = z.object({
  /** Agent toolsets this agent may use (intersected with the owner's global policy); undefined = no extra limit. */
  toolsets: z.array(agentToolsetIdSchema).optional(),
  /** Plan mode: the agent reads and reasons, never edits. */
  readonly: z.boolean().optional(),
})
export type AgentTools = z.infer<typeof agentToolsSchema>

export const AGENT_PROJECT_MODES = ["off", "auto", "manual"] as const
export type AgentProjectMode = (typeof AGENT_PROJECT_MODES)[number]
export const agentProjectModeSchema = z.enum(AGENT_PROJECT_MODES)

export interface GoraAgentView {
  id: string
  slug: string
  name: string
  description: string
  icon: string | null
  color: string | null
  systemPrompt: string
  skills: string[]
  specialization: string | null
  engine: string | null
  model: string | null
  effort: string | null
  tools: AgentTools
  kind: "system" | "user"
  builtinKey: string | null
  sortOrder: number
  archived: boolean
  revision: number
  createdAt: number
  updatedAt: number
}

/** Fields an owner can write (create and update). */
export const agentFieldsSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(600).default(""),
  icon: z.string().max(40).nullable().optional(),
  color: z.string().max(32).nullable().optional(),
  systemPrompt: z.string().max(60_000).default(""),
  skills: z.array(z.string().min(1).max(120)).max(40).default([]),
  specialization: z.string().max(200).nullable().optional(),
  engine: z.string().max(80).nullable().optional(),
  model: z.string().max(200).nullable().optional(),
  effort: z.string().max(40).nullable().optional(),
  tools: agentToolsSchema.default({}),
})
export const createAgentInputSchema = agentFieldsSchema.extend({ slug: agentSlugSchema.optional() })
export const updateAgentInputSchema = z.object({
  id: z.string().min(1),
  patch: agentFieldsSchema.partial().extend({ slug: agentSlugSchema.optional() }),
})
export type CreateAgentInput = z.infer<typeof createAgentInputSchema>
export type UpdateAgentInput = z.infer<typeof updateAgentInputSchema>
