/**
 * The owner's routing policy for AI-initiated engine choices: which engines
 * may be used (allow / forbid), which are preferred per kind of work
 * (priorities, optionally strict), what happens when the chosen engine is at
 * its limit, and an owner ceiling (highest model tier, deepest effort).
 *
 * Stored in kv (`subagent_routing` globally, `subagent_routing:project:<id>`
 * per project, `model_profiles` for profile overrides); no migration.
 * Pure types, schemas, merge and wording: the server gate is
 * `main/lib/subagents/routing-policy.ts`.
 */
import { z } from "zod"
import { globMatches, MODEL_TIERS, TIER_RANK, type ModelTier } from "./model-profiles"

/** `model` omitted: every model of the provider. A trailing `*` is a prefix wildcard, in provider and model. */
export const agentRefSchema = z.object({
  provider: z.string().min(1).max(200),
  model: z.string().min(1).max(500).optional(),
})
export type AgentRef = z.infer<typeof agentRefSchema>

export const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const
export type CeilingEffort = (typeof EFFORT_ORDER)[number]

export const priorityEntrySchema = z.object({
  taskKind: z.string().min(1).max(40),
  prefer: z.array(agentRefSchema.extend({ effort: z.string().min(1).max(40).optional() })).max(30),
  /** Only these, in this order: nothing else is considered for this kind. */
  strict: z.boolean().optional(),
})
export type PriorityEntry = z.infer<typeof priorityEntrySchema>

export const ON_LIMIT = ["next-priority", "ask", "refuse"] as const
export type OnLimit = (typeof ON_LIMIT)[number]

export const ceilingSchema = z.object({
  /** The highest model tier an AI may choose (light < standard < top). Unset: no ceiling. */
  maxTier: z.enum(MODEL_TIERS).optional(),
  /** The deepest effort an AI may ask for; `ultra` is above `max`. Unset: no ceiling. */
  maxEffort: z.enum(EFFORT_ORDER).optional(),
})
export type RoutingCeiling = z.infer<typeof ceilingSchema>

const policyBody = {
  /** null: everything usable is allowed; a list: only these. */
  allow: z.array(agentRefSchema).max(200).nullable(),
  forbid: z.array(agentRefSchema).max(200),
  priorities: z.array(priorityEntrySchema).max(60),
  onLimit: z.enum(ON_LIMIT),
  ceiling: ceilingSchema,
  /** Which kind of work a `subagent_type` (explore, review, an owner's agent name) means. */
  subagentTypes: z.record(z.string().min(1).max(100), z.string().min(1).max(40)),
}

export const routingPolicySchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  ...policyBody,
})
export type SubagentRoutingPolicy = z.infer<typeof routingPolicySchema>

/** A project's changes on top of the global policy; every field optional. */
export const projectRoutingOverrideSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  /** The project follows the global policy as is when off. */
  enabled: z.boolean(),
  allow: policyBody.allow.optional(),
  forbid: policyBody.forbid.optional(),
  priorities: policyBody.priorities.optional(),
  onLimit: policyBody.onLimit.optional(),
  ceiling: ceilingSchema.optional(),
  subagentTypes: policyBody.subagentTypes.optional(),
})
export type ProjectRoutingOverride = z.infer<typeof projectRoutingOverrideSchema>

/** The input the owner saves: the policy without server-owned fields. */
export const saveRoutingPolicySchema = z.object({
  scope: z.union([z.object({ kind: z.literal("global") }), z.object({ kind: z.literal("project"), projectId: z.string().min(1).max(200) })]),
  expectedRevision: z.number().int().nonnegative(),
  policy: z.object({
    enabled: z.boolean().optional(),
    allow: policyBody.allow.optional(),
    forbid: policyBody.forbid.optional(),
    priorities: policyBody.priorities.optional(),
    onLimit: policyBody.onLimit.optional(),
    ceiling: ceilingSchema.optional(),
    subagentTypes: policyBody.subagentTypes.optional(),
  }),
})
export type SaveRoutingPolicyInput = z.infer<typeof saveRoutingPolicySchema>

export const routingPolicyQuerySchema = z.object({ projectId: z.string().min(1).max(200).optional() }).optional()

export function emptyRoutingPolicy(): SubagentRoutingPolicy {
  return { version: 1, revision: 0, updatedAt: 0, allow: null, forbid: [], priorities: [], onLimit: "next-priority", ceiling: {}, subagentTypes: {} }
}

/** What the gate reads: the global policy with the project's override merged in. */
export interface EffectiveRoutingPolicy extends Omit<SubagentRoutingPolicy, "version"> {
  /** Changes whenever the global policy or the project's override does: a cache key. */
  revisionKey: string
}

export function refMatches(ref: AgentRef, provider: string, model: string | null | undefined): boolean {
  if (!globMatches(ref.provider, provider)) return false
  if (ref.model === undefined || ref.model === "*") return true
  if (!model) return false
  // A level suffix (`gpt-6[high]`) does not make a different model for the owner's rules.
  return globMatches(ref.model, model) || globMatches(ref.model, model.replace(/\[[^\]]*\]$/, ""))
}

export function anyRefMatches(refs: readonly AgentRef[], provider: string, model: string | null | undefined): boolean {
  return refs.some((ref) => refMatches(ref, provider, model))
}

const refKey = (ref: AgentRef) => `${ref.provider}\u0000${ref.model ?? ""}`
const unionRefs = (a: readonly AgentRef[], b: readonly AgentRef[]): AgentRef[] => {
  const seen = new Set<string>()
  return [...a, ...b].filter((ref) => (seen.has(refKey(ref)) ? false : (seen.add(refKey(ref)), true)))
}

/** What both lists let through: of two overlapping refs the narrower one is kept, so a project can never widen the global list. */
function intersectAllow(globalList: readonly AgentRef[], projectList: readonly AgentRef[]): AgentRef[] {
  const kept: AgentRef[] = []
  for (const p of projectList) {
    for (const g of globalList) {
      if (refMatches(g, p.provider, p.model)) kept.push(p)
      else if (refMatches(p, g.provider, g.model)) kept.push(g)
    }
  }
  return unionRefs(kept, [])
}

/** The stricter of two ceilings, field by field. */
export function mergeCeilings(a: RoutingCeiling, b: RoutingCeiling | undefined): RoutingCeiling {
  if (!b) return a
  const maxTier = a.maxTier && b.maxTier ? (TIER_RANK[a.maxTier] <= TIER_RANK[b.maxTier] ? a.maxTier : b.maxTier) : a.maxTier ?? b.maxTier
  const maxEffort = a.maxEffort && b.maxEffort ? (effortRank(a.maxEffort) <= effortRank(b.maxEffort) ? a.maxEffort : b.maxEffort) : a.maxEffort ?? b.maxEffort
  return { ...(maxTier ? { maxTier } : {}), ...(maxEffort ? { maxEffort } : {}) }
}

/**
 * Merge rules (the project can only narrow the global policy, except for priorities):
 * forbid is the union; allow is intersected (a project list is dropped to what the global list lets through);
 * the ceiling is the stricter one; priorities of a kind in the project replace the global entry of that kind;
 * onLimit and subagentTypes are the project's when it sets them.
 */
export function mergeRoutingPolicy(global: SubagentRoutingPolicy, project: ProjectRoutingOverride | null): EffectiveRoutingPolicy {
  const key = `${global.revision}:${project?.enabled ? project.revision : 0}`
  const { version: _version, ...rest } = global
  if (!project || !project.enabled) return { ...rest, revisionKey: key }
  let allow = global.allow
  if (project.allow !== undefined) {
    if (project.allow === null) allow = global.allow
    else if (global.allow === null) allow = project.allow
    else allow = intersectAllow(global.allow, project.allow)
  }
  const priorities = [...global.priorities.filter((entry) => !project.priorities?.some((own) => own.taskKind === entry.taskKind)), ...(project.priorities ?? [])]
  return {
    ...rest,
    allow,
    forbid: unionRefs(global.forbid, project.forbid ?? []),
    priorities,
    onLimit: project.onLimit ?? global.onLimit,
    ceiling: mergeCeilings(global.ceiling, project.ceiling),
    subagentTypes: { ...global.subagentTypes, ...(project.subagentTypes ?? {}) },
    revisionKey: key,
  }
}

/** Whether the policy restricts or steers anything (an empty policy changes no behaviour). */
export function isPolicyActive(policy: EffectiveRoutingPolicy | null | undefined): boolean {
  if (!policy) return false
  return policy.allow !== null || policy.forbid.length > 0 || policy.priorities.length > 0 || policy.onLimit !== "next-priority" ||
    policy.ceiling.maxTier !== undefined || policy.ceiling.maxEffort !== undefined
}

export function effortRank(effort: string | null | undefined): number {
  if (!effort) return -1
  const level = effort.trim().toLowerCase().replace(/^ultra:/, "ultra")
  const index = EFFORT_ORDER.indexOf(level as CeilingEffort)
  return index
}

/** `ultra:high` and `ultra` are both ultra for the ceiling. */
export function isUltraEffort(effort: string | null | undefined): boolean {
  return !!effort && effort.trim().toLowerCase().startsWith("ultra")
}

export function tierAllowed(tier: ModelTier, ceiling: RoutingCeiling): boolean {
  return !ceiling.maxTier || TIER_RANK[tier] <= TIER_RANK[ceiling.maxTier]
}

/**
 * The effort an AI may use under the ceiling: the asked one when it fits, else the ceiling's own level
 * (`ultra:<level>` keeps its level when that fits). `changed` says the ask was lowered.
 */
export function clampEffort(effort: string | null | undefined, ceiling: RoutingCeiling): { effort: string | null; changed: boolean } {
  if (!effort || !ceiling.maxEffort) return { effort: effort ?? null, changed: false }
  const max = ceiling.maxEffort
  const maxRank = effortRank(max)
  if (isUltraEffort(effort)) {
    if (max === "ultra") return { effort, changed: false }
    const [, level] = effort.trim().toLowerCase().split(":")
    if (level && effortRank(level) >= 0 && effortRank(level) <= maxRank) return { effort: level, changed: true }
    return { effort: max, changed: true }
  }
  const rank = effortRank(effort)
  if (rank < 0 || rank <= maxRank) return { effort, changed: false }
  return { effort: max, changed: true }
}

/** The ceiling and rules in plain words, for the agent's catalog and prompt (English, not UI text). */
export function describeRoutingPolicy(policy: EffectiveRoutingPolicy | null | undefined): string[] {
  if (!policy || !isPolicyActive(policy)) return []
  const ref = (item: AgentRef) => (item.model ? `${item.provider}/${item.model}` : item.provider)
  const lines: string[] = []
  if (policy.allow !== null) lines.push(`Only these engines may be used: ${policy.allow.map(ref).join(", ") || "none"}.`)
  if (policy.forbid.length) lines.push(`Never use: ${policy.forbid.map(ref).join(", ")}.`)
  if (policy.ceiling.maxTier) lines.push(`Do not use models above the "${policy.ceiling.maxTier}" tier (light < standard < top; Opus-class is top, Sonnet-class standard, Haiku-class light).`)
  if (policy.ceiling.maxEffort) lines.push(`Do not ask for an effort deeper than "${policy.ceiling.maxEffort}"${policy.ceiling.maxEffort === "ultra" ? "" : " (ultra is off)"}; a deeper ask is lowered.`)
  for (const entry of policy.priorities) {
    if (!entry.prefer.length) continue
    lines.push(`For ${entry.taskKind === "*" ? "any work" : `"${entry.taskKind}" work`} ${entry.strict ? "use only" : "prefer"}: ${entry.prefer.map((item) => ref(item) + (item.effort ? ` (${item.effort})` : "")).join(" > ")}.`)
  }
  if (policy.onLimit === "refuse") lines.push("When the chosen engine is at its usage limit, do not move the work to another one: report it.")
  else if (policy.onLimit === "ask") lines.push("When the chosen engine is at its usage limit, ask the owner before using another one.")
  return lines
}
