/**
 * The draft the routing settings edit, and the pure steps from a stored policy to a draft and back.
 * Kept apart from the component so the rules (one list per mode, strict kinds, project merge) are tested.
 */
import type { AgentRef, CeilingEffort, OnLimit, PriorityEntry, RoutingCeiling, SaveRoutingPolicyInput } from "../../../shared/subagent-routing"
import type { ModelTier } from "../../../shared/model-profiles"
import { BUILTIN_TASK_KINDS } from "../../../shared/model-profiles"

export type RoutingMode = "forbid" | "allow"

export interface RoutingDraft {
  /** `forbid`: the marked engines are not used; `allow`: only the marked ones are. */
  mode: RoutingMode
  marks: AgentRef[]
  priorities: PriorityEntry[]
  onLimit: OnLimit
  maxTier: ModelTier | "none"
  maxEffort: CeilingEffort | "none"
  /** A project's own rules on or off (always true for the global scope). */
  enabled: boolean
}

export interface StoredRouting {
  allow?: AgentRef[] | null
  forbid?: AgentRef[]
  priorities?: PriorityEntry[]
  onLimit?: OnLimit
  ceiling?: RoutingCeiling
  enabled?: boolean
}

export const EMPTY_DRAFT: RoutingDraft = { mode: "forbid", marks: [], priorities: [], onLimit: "next-priority", maxTier: "none", maxEffort: "none", enabled: true }

export const refKey = (ref: AgentRef): string => `${ref.provider}\u0000${ref.model ?? ""}`
export const sameRef = (a: AgentRef, b: AgentRef): boolean => refKey(a) === refKey(b)

export function draftFromStored(stored: StoredRouting | null | undefined, scope: "global" | "project"): RoutingDraft {
  if (!stored) return { ...EMPTY_DRAFT, enabled: scope === "global" }
  const allow = stored.allow ?? null
  return {
    mode: allow !== null ? "allow" : "forbid",
    marks: allow !== null ? allow : stored.forbid ?? [],
    priorities: stored.priorities ?? [],
    onLimit: stored.onLimit ?? "next-priority",
    maxTier: stored.ceiling?.maxTier ?? "none",
    maxEffort: stored.ceiling?.maxEffort ?? "none",
    enabled: scope === "global" ? true : stored.enabled ?? false,
  }
}

/** The fields the server stores for this draft. A project also says whether its own rules are on. */
export function patchFromDraft(draft: RoutingDraft, scope: "global" | "project"): SaveRoutingPolicyInput["policy"] {
  const ceiling: RoutingCeiling = {
    ...(draft.maxTier !== "none" ? { maxTier: draft.maxTier } : {}),
    ...(draft.maxEffort !== "none" ? { maxEffort: draft.maxEffort } : {}),
  }
  return {
    allow: draft.mode === "allow" ? draft.marks : null,
    forbid: draft.mode === "forbid" ? draft.marks : [],
    priorities: draft.priorities.filter((entry) => entry.prefer.length > 0),
    onLimit: draft.onLimit,
    ceiling,
    ...(scope === "project" ? { enabled: draft.enabled } : {}),
  }
}

export function isMarked(marks: readonly AgentRef[], ref: AgentRef): boolean {
  return marks.some((mark) => sameRef(mark, ref))
}

/** A model is covered when its whole provider is marked. */
export function isCovered(marks: readonly AgentRef[], ref: AgentRef): boolean {
  return ref.model !== undefined && marks.some((mark) => mark.provider === ref.provider && mark.model === undefined)
}

export function toggleMark(marks: readonly AgentRef[], ref: AgentRef): AgentRef[] {
  if (isMarked(marks, ref)) return marks.filter((mark) => !sameRef(mark, ref))
  // Marking a provider replaces the marks of its models.
  const rest = ref.model === undefined ? marks.filter((mark) => mark.provider !== ref.provider) : marks
  return [...rest, ref]
}

function withEntry(priorities: readonly PriorityEntry[], kind: string, change: (entry: PriorityEntry) => PriorityEntry): PriorityEntry[] {
  const index = priorities.findIndex((entry) => entry.taskKind === kind)
  if (index < 0) return [...priorities, change({ taskKind: kind, prefer: [] })]
  return priorities.map((entry, i) => (i === index ? change(entry) : entry))
}

export function addPreference(priorities: readonly PriorityEntry[], kind: string, ref: AgentRef): PriorityEntry[] {
  return withEntry(priorities, kind, (entry) => (entry.prefer.some((item) => sameRef(item, ref)) ? entry : { ...entry, prefer: [...entry.prefer, ref] }))
}

export function removePreference(priorities: readonly PriorityEntry[], kind: string, index: number): PriorityEntry[] {
  return priorities.flatMap((entry) => {
    if (entry.taskKind !== kind) return [entry]
    const prefer = entry.prefer.filter((_, i) => i !== index)
    return prefer.length ? [{ ...entry, prefer }] : []
  })
}

export function movePreference(priorities: readonly PriorityEntry[], kind: string, index: number, delta: -1 | 1): PriorityEntry[] {
  return priorities.map((entry) => {
    if (entry.taskKind !== kind) return entry
    const target = index + delta
    if (target < 0 || target >= entry.prefer.length) return entry
    const prefer = [...entry.prefer]
    ;[prefer[index], prefer[target]] = [prefer[target]!, prefer[index]!]
    return { ...entry, prefer }
  })
}

export function setStrict(priorities: readonly PriorityEntry[], kind: string, strict: boolean): PriorityEntry[] {
  return priorities.map((entry) => (entry.taskKind === kind ? { ...entry, strict: strict || undefined } : entry))
}

/** Kinds the owner can still add a list for, `*` (any work) first. */
export function addableKinds(priorities: readonly PriorityEntry[]): string[] {
  const used = new Set(priorities.map((entry) => entry.taskKind))
  return ["*", ...BUILTIN_TASK_KINDS].filter((kind) => !used.has(kind))
}

export function draftsEqual(a: RoutingDraft, b: RoutingDraft): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}
