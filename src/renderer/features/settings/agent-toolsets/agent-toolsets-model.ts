/**
 * Settings → Инструменты → «Инструменты агентов»: the small decisions of the tab, kept out of the component so they can be
 * tested. The contract (sets, policy, guard, defaults) is shared/agent-toolsets.ts.
 */
import {
  AGENT_TOOLSETS,
  agentSpendGuardSchema,
  type AgentStudioDefaults,
  type AgentToolsetId,
  type AgentToolsetPolicy,
  type AgentToolsetView,
  type AgentToolsetsOverview,
  type AgentToolsetsPatch,
} from "../../../../shared/agent-toolsets"
import type { Translate } from "../../../../shared/i18n"
import type { StudioAudioKind, StudioKind } from "../../../../shared/studio"

/** The order of the rows: what agents make, then what they process with, then the helpers. */
export const TOOLSET_ORDER: readonly AgentToolsetId[] = ["studio-image", "studio-video", "studio-audio", "studio-transcribe", "studio-providers", "media-process", "blender", "browser", "decisions"]

/** One default model a Studio set holds: which saved field, which catalog it is picked from, and which sub-kind of audio it takes. */
export interface ToolsetDefaultField { field: keyof AgentStudioDefaults; kind: StudioKind; audioKind: StudioAudioKind | null }

/** The default-model pickers of each Studio set: image and video one each, sound three (speech, music, effects), transcription one. */
export const TOOLSET_DEFAULTS: Partial<Record<AgentToolsetId, readonly ToolsetDefaultField[]>> = {
  "studio-image": [{ field: "image", kind: "image", audioKind: null }],
  "studio-video": [{ field: "video", kind: "video", audioKind: null }],
  "studio-audio": [
    { field: "speech", kind: "audio", audioKind: "speech" },
    { field: "music", kind: "audio", audioKind: "music" },
    { field: "sfx", kind: "audio", audioKind: "sfx" },
  ],
  "studio-transcribe": [{ field: "transcribe", kind: "transcript", audioKind: null }],
}

/** The saved default of one field; a store written before audio existed lacks the new keys, which read as "not chosen". */
export const defaultOf = (defaults: Partial<AgentStudioDefaults>, field: keyof AgentStudioDefaults): string | null => defaults[field] ?? null

/** The sets in the tab's order; one the server did not send still shows, off the contract's defaults. */
export function orderedSets(overview: Pick<AgentToolsetsOverview, "sets">): AgentToolsetView[] {
  const byId = new Map(overview.sets.map((set) => [set.id, set]))
  return TOOLSET_ORDER.flatMap((id) => {
    const set = byId.get(id)
    return set ? [{ ...set, spec: set.spec ?? AGENT_TOOLSETS[id] }] : []
  })
}

/** What the server will answer to a patch, as far as the tab can tell: shown at once, replaced by the real answer. */
export function applyToolsetsPatch(overview: AgentToolsetsOverview, patch: AgentToolsetsPatch): AgentToolsetsOverview {
  return {
    ...overview,
    sets: patch.policies ? overview.sets.map((set) => (patch.policies![set.id] ? { ...set, policy: patch.policies![set.id]! } : set)) : overview.sets,
    guard: patch.guard ?? overview.guard,
    defaults: patch.defaults ?? overview.defaults,
  }
}

/** One set's policy with a change, as the patch the server takes (a whole policy per set). */
export const policyPatch = (set: Pick<AgentToolsetView, "id" | "policy">, change: Partial<AgentToolsetPolicy>): AgentToolsetsPatch =>
  ({ policies: { [set.id]: { ...set.policy, ...change } } as AgentToolsetsPatch["policies"] })

/** A set that is on but works nowhere: its switch does nothing, so the row says «Нигде» in full colour. */
export const worksNowhere = (set: Pick<AgentToolsetView, "spec" | "policy">): boolean =>
  set.policy.enabled && !(set.spec.hubCapable && set.policy.hub) && set.policy.projects === "selected" && set.policy.projectPaths.length === 0

/** «Выключено», «Везде», «Только главный чат», «Проекты: 2»… — where a set works, in a few words (the closed row shows it). */
export function whereSummary(set: Pick<AgentToolsetView, "spec" | "policy">, t: Translate): string {
  if (!set.policy.enabled) return t("settings.agentTools.where.off")
  const hub = set.spec.hubCapable && set.policy.hub
  const all = set.policy.projects === "all"
  const count = set.policy.projectPaths.length
  if (all) return t(hub ? "settings.agentTools.where.everywhere" : "settings.agentTools.where.allProjects")
  if (count > 0) return t(hub ? "settings.agentTools.where.hubAndSome" : "settings.agentTools.where.someProjects", { count })
  return t(hub ? "settings.agentTools.where.hubOnly" : "settings.agentTools.where.nowhere")
}

/** Why a set cannot run right now, as a pack key; an unknown reason gets the general line. */
/** The line under a set that cannot work now; "not-installed" names what is missing for that set. */
export function unavailableKey(reason: string | null, setId?: string): string {
  switch (reason) {
    case "no-provider": return "settings.agentTools.unavailable.noProvider"
    case "no-ffmpeg": return "settings.agentTools.unavailable.noFfmpeg"
    case "not-installed":
      return setId === "browser" ? "settings.agentTools.unavailable.notInstalledBrowser"
        : setId === "decisions" ? "settings.agentTools.unavailable.notInstalledDecisions"
        : "settings.agentTools.unavailable.notInstalled"
    default: return "settings.agentTools.unavailable.unknown"
  }
}

export type MoneyField = "approveAboveUsd" | "monthlyCapUsd"
/** The largest sum each guard field takes, read from the contract's schema so the tab never drifts from it. */
export const MONEY_MAX: Record<MoneyField, number> = {
  approveAboveUsd: agentSpendGuardSchema.shape.approveAboveUsd.maxValue ?? 1000,
  monthlyCapUsd: agentSpendGuardSchema.shape.monthlyCapUsd.maxValue ?? 100_000,
}

/** A sum the owner typed: "1,5" and "$2" are fine; null when it is not a sum from 0 to the field's limit. */
export function parseUsd(text: string, max: number): number | null {
  const cleaned = text.trim().replace(/^\$/, "").replace(/\s+/g, "").replace(",", ".")
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null
  const value = Number(cleaned)
  return Number.isFinite(value) && value >= 0 && value <= max ? value : null
}

/** A sum as the field shows it: "0.50", "20", "1.25" (no currency sign: the field has its own). */
export const usdFieldText = (value: number): string => {
  const rounded = Math.round(value * 100) / 100
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2)
}

/** Agents have used up the month: a cap of 0 is «не тратят совсем», not a used-up one. */
export const capReached = (spentUsd: number, capUsd: number): boolean => capUsd > 0 && spentUsd >= capUsd

/** The last part of a project path, for a chosen project Gora no longer lists. */
export const pathName = (path: string): string => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path
