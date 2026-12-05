import { z } from "zod"
import { isCustomAcpProviderId, type CustomAcpProviderId } from "./custom-acp"
import { isOpenAICompatibleProviderId, type OpenAICompatibleProviderId } from "./openai-compatible"
import { isAgentProviderId, type AgentProviderId } from "./provider-policy"
import type { ReasoningCapability, UltraMode } from "./model-config"
import type { CatalogProfile } from "./model-profiles"

/** `openai:<connectionId>`: an API agent, an OpenAI-compatible endpoint run by Gora's own agent loop. */
export type ManagedSubagentProviderId = AgentProviderId | CustomAcpProviderId | OpenAICompatibleProviderId
export function isManagedSubagentProviderId(value: unknown): value is ManagedSubagentProviderId {
  return isAgentProviderId(value) || isCustomAcpProviderId(value) || isOpenAICompatibleProviderId(value)
}

/** What Settings can save as the subagent default: any managed engine, a coding CLI, a custom ACP agent, a local model (`acp:local-…`) or an API agent (`openai:<id>`). */
export function isDefaultableSubagentProvider(value: unknown): value is ManagedSubagentProviderId {
  return isManagedSubagentProviderId(value)
}

export const managedSubagentProviderSchema = z.string().refine(isManagedSubagentProviderId, "Unsupported coding-subagent provider")
const modelIdSchema = z.string().min(1).max(500).refine(value => value.trim().length > 0, "A model ID must not be blank")
export const legacySubagentSnapshotSchema = z.object({
  profileKey: z.string().min(1).max(1000),
  provider: z.string().min(1).max(200),
  model: modelIdSchema.nullable().optional(),
})
export type LegacySubagentSnapshot = z.infer<typeof legacySubagentSnapshotSchema>

export interface SubagentSelection {
  provider: string
  model?: string | null
  /** The reasoning level the parent runs at; a child that inherits the engine inherits it. */
  effort?: string | null
}
export interface SubagentDefaultPolicy extends SubagentSelection {
  model: string | null
  revision: number
  updatedAt: number
}
export const saveSubagentDefaultsSchema = z.object({
  expectedRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  // Any managed engine: a coding CLI, a custom ACP agent, a local model or an API agent (the catalog check below decides what can run).
  provider: z.string().refine(isDefaultableSubagentProvider, "Unsupported coding-subagent provider"),
  model: modelIdSchema.nullable(),
  profileKey: z.string().min(1).max(1000).optional(),
})
export type SaveSubagentDefaultsInput = z.infer<typeof saveSubagentDefaultsSchema>
export type SaveSubagentDefaultsResult =
  | { ok: true; policy: SubagentDefaultPolicy }
  | { ok: false; reason: "conflict"; current: SubagentDefaultPolicy | null }

export type SubagentSelectionSource = "explicit" | "profile" | "legacy-snapshot" | "parent-legacy"
export interface ResolvedSubagentSelection {
  provider: string
  model?: string
  source: SubagentSelectionSource
  modelSource: SubagentSelectionSource | "provider-default"
  policyRevision?: number
}
export interface SubagentSelectionInput {
  explicit?: { provider?: string; model?: string | null }
  policy?: SubagentDefaultPolicy | null
  legacySnapshot?: LegacySubagentSnapshot | null
  parent?: SubagentSelection | null
}

/** Selection only: the runtime validates the chosen provider/model afterward. */
export function resolveSubagentSelection(input: SubagentSelectionInput): ResolvedSubagentSelection {
  const base = input.policy ?? input.legacySnapshot ?? input.parent
  const baseSource: Exclude<SubagentSelectionSource, "explicit"> = input.policy
    ? "profile" : input.legacySnapshot ? "legacy-snapshot" : "parent-legacy"
  const explicitProvider = input.explicit?.provider !== undefined
  const explicitModel = input.explicit?.model !== undefined
  const provider = explicitProvider ? input.explicit!.provider! : base?.provider
  if (!provider) throw new Error("Choose a subagent default provider or specify a provider for this Task.")
  const matchingBase = base?.provider === provider
  const selectedModel = explicitModel ? input.explicit!.model : matchingBase ? base?.model : undefined
  if (typeof selectedModel === "string" && !selectedModel.trim()) {
    throw new Error("A subagent model ID must not be blank; choose the provider-default option explicitly instead.")
  }
  const model = selectedModel == null ? undefined : selectedModel
  const usesPolicy = Boolean(input.policy && (!explicitProvider || (!explicitModel && matchingBase)))
  return {
    provider,
    model,
    source: explicitProvider || explicitModel ? "explicit" : baseSource,
    modelSource: !model ? "provider-default" : explicitModel ? "explicit" : baseSource,
    ...(usesPolicy ? { policyRevision: input.policy!.revision } : {}),
  }
}

export type SubagentCatalogModelSource = "runtime" | "configured" | "unsupported" | "unavailable"
/** What kind of engine a catalog entry is (how it is paid for and where it runs). */
export type SubagentProviderKind = "subscription" | "api" | "local" | "custom-acp" | "api-agent"
export interface SubagentCatalogModel {
  id: string
  name: string
  /**
   * API agents only: the tool-call smoke test of the Local models manager. `fails` = the model writes tool calls as plain text,
   * so it cannot do tool work (files, shell); `works` / `unknown` otherwise (a hosted endpoint is not tested).
   */
  toolCalls?: "works" | "fails" | "unknown"
  /** The levels the model really has, when its runtime says so (Claude discovery, Kimi's config or session). */
  reasoning?: ReasoningCapability
  /** Levels a task or Task child may pass as `effort` with this model (Claude, Kimi; Codex has them as id suffixes). */
  efforts?: string[]
  /** `effort: "ultra"` with this model: native mode (Claude ultracode) or its level plus Gora's fan-out (Claude without it, Kimi). */
  ultra?: UltraMode
  /** What the model is good at, its speed, cost and tier (shared/model-profiles). */
  profile?: CatalogProfile
  /** For the agent: allowed, preferred#n(kind) or forbidden: reason (the owner routing policy). */
  policy?: string
  /** This model alone is stopped on its own usage window (Claude weekly Opus / Sonnet), the provider is not. */
  limited?: { until: number | null; text: string; advisory?: boolean }
}
export interface SubagentCatalogEntry {
  id: string
  label: string
  codingSubagentSupported: boolean
  configured: boolean
  available: boolean
  detail: string | null
  modelSource: SubagentCatalogModelSource
  models: SubagentCatalogModel[]
  /** Subscription CLI, API key, a local model on the owner's server, or a custom ACP agent. */
  kind?: SubagentProviderKind
  /** For the agent that picks an engine: what it is good at, speed and cost (English). */
  hint?: string
  supportsProviderDefault: boolean
  defaultModelId: string | null
  /**
   * The listed model the provider itself runs when none is named (Kimi's
   * `default_model`). Only for reading that model's levels: it is never
   * passed as the model, so an omitted model stays the provider's own choice.
   */
  ownDefaultModelId?: string | null
  allowsCustomModel: boolean
  stale: boolean
  /** How the provider can be used right now, for the agent that picks one (see `status` for the words). */
  state?: "available" | "limited" | "not-configured" | "unavailable" | "forbidden"
  /** One line: "available (42% of its tightest usage window used)", "limited until 21 Dec, 20:11 (Europe/Moscow): usage limit reached", "not configured". */
  status?: string
  /** How full the provider's tightest usage window is (0-100), when known. */
  usedPercent?: number | null
  /**
   * The provider is stopped on its usage limit now (a run failed on it, or its
   * plan window is used up): no task or Task child is started on it. `until`
   * is epoch ms (null: the provider did not say); `text` is the line agents
   * read, with the reset in the owner's time zone.
   */
  limited?: { until: number | null; text: string; /** Only a usage-window reading, no run failed on it: work may still start. */ advisory?: boolean }
}
export interface SubagentCatalog {
  providers: SubagentCatalogEntry[]
}
export interface ManagedSubagentSelection extends ResolvedSubagentSelection {
  provider: ManagedSubagentProviderId
  /** The Task's own level or `ultra`, checked against the model (Codex: already in `model` as the id suffix). */
  effort?: string
  catalog: { source: SubagentCatalogModelSource; stale: boolean }
  /** The default provider could not take the work (usage limit, not connected), so this one did: the line the caller is told. */
  fallbackNote?: string
  /** The owner's ceiling lowered the asked effort: the line the caller is told (not a move, so it never shows as «moved»). */
  effortNote?: string
  /**
   * The model the engine itself runs when none is named (Kimi's `default_model`). `model` stays empty so the
   * engine keeps its own choice; this one is only for showing which model that is.
   */
  reportedModel?: string
}
