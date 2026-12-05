import { REASONING_LEVELS } from "../../../shared/model-config"
import type { SubagentCatalog, SubagentCatalogEntry } from "../../../shared/subagent-selection"

/** Words that are a level when they are an id's suffix (`[high]`, `[ultra]`); `[1m]` is part of a model's name. */
const LEVEL_SUFFIXES: ReadonlySet<string> = new Set([...REASONING_LEVELS.filter((level) => level !== "off" && level !== "on"), "ultra"])

/**
 * Task model validation against the provider's current catalog (the same
 * `getSubagentCatalog` projection `project_tasks action=providers` and managed
 * subagents use: claude/codex/cursor runtime discovery, provider availability,
 * configured models for the rest).
 *
 * Model ids may carry a reasoning suffix (`gpt-6-luna[xhigh]`); a substitute
 * keeps the requested suffix.
 */

export interface ParsedModelId {
  base: string
  effort: string | null
}

export function parseModelId(id: string): ParsedModelId {
  const match = id.trim().match(/^(.*?)(?:\[([^\]]*)\])?$/)
  const base = match?.[1]?.trim() || id.trim()
  const effort = match?.[2]?.trim() || null
  return { base, effort }
}

export type ModelCheck =
  /** Known to the catalog (or nothing to check). */
  | { status: "ok"; model: string | null }
  /** The catalog could not answer (offline, provider disconnected, custom model ids). */
  | { status: "unchecked"; model: string | null; reason: string }
  /** Gone from the catalog; `model` is the closest available one. */
  | { status: "substituted"; model: string; from: string; available: string[] }
  /** Gone and nothing to substitute. */
  | { status: "unavailable"; model: null; from: string; available: string[] }

/**
 * A full Claude model id (`claude-sonnet-5-5`, `claude-opus-5-5[1m]`). Claude
 * Code takes these next to its aliases, while its runtime catalog lists only
 * the aliases (default/opus/sonnet/haiku), so the alias list cannot judge them.
 */
export const CLAUDE_FULL_MODEL_ID = /^claude-[a-z0-9][a-z0-9.-]*(\[[a-z0-9]+\])?$/i

export function isClaudeFullModelId(provider: string, model: string): boolean {
  return provider === "claude-code" && CLAUDE_FULL_MODEL_ID.test(model)
}

function commonPrefix(a: string, b: string): number {
  let index = 0
  while (index < a.length && index < b.length && a[index] === b[index]) index += 1
  return index
}

/** Pure check of one model id against one provider catalog entry. */
export function checkModelAgainstCatalog(model: string | null | undefined, entry: SubagentCatalogEntry | undefined): ModelCheck {
  const wanted = model?.trim() || null
  if (!wanted) return { status: "ok", model: null }
  if (!entry) return { status: "unchecked", model: wanted, reason: "provider not in catalog" }
  if (!entry.available || entry.modelSource !== "runtime" || entry.stale) {
    return { status: "unchecked", model: wanted, reason: entry.detail ?? "model catalog unavailable" }
  }
  if (entry.allowsCustomModel) return { status: "unchecked", model: wanted, reason: "provider accepts custom models" }
  const ids = entry.models.map((m) => m.id)
  if (!ids.length) return { status: "unchecked", model: wanted, reason: "empty model catalog" }
  if (ids.includes(wanted)) return { status: "ok", model: wanted }
  // Never "substitute" a full Claude id with the closest alias (that was `default`, i.e. Opus on Max).
  if (isClaudeFullModelId(entry.id, wanted)) {
    return { status: "unchecked", model: wanted, reason: "full Claude model id; Claude Code resolves it" }
  }

  const want = parseModelId(wanted)
  const parsed = ids.map((id) => ({ id, ...parseModelId(id) }))
  const sameBase = parsed.filter((p) => p.base === want.base)
  if (sameBase.length) {
    // The base model exists. A bare catalog (no per-effort ids) accepts any
    // suffix; otherwise the requested effort must exist for that base.
    // Claude Code is the exception: its ids take a name suffix (`opus[1m]`) but
    // never a level, which is `--effort` beside the model, so `opus[high]`
    // runs as `opus` instead of reaching the CLI as a model name.
    if (!want.effort) return { status: "ok", model: wanted }
    if (sameBase.every((p) => p.effort === null)) {
      if (entry.id !== "claude-code" || !LEVEL_SUFFIXES.has(want.effort)) return { status: "ok", model: wanted }
      return { status: "substituted", model: want.base, from: wanted, available: ids }
    }
    if (sameBase.some((p) => p.effort === want.effort)) return { status: "ok", model: wanted }
  }

  const defaultBase = entry.defaultModelId ? parseModelId(entry.defaultModelId).base : null
  let best: (typeof parsed)[number] | null = null
  let bestScore = -1
  parsed.forEach((candidate, index) => {
    const score =
      commonPrefix(candidate.base, want.base) * 1000 +
      (candidate.effort === want.effort ? 100 : 0) +
      (candidate.base === defaultBase ? 10 : 0) -
      index / 1000
    if (score > bestScore) {
      bestScore = score
      best = candidate
    }
  })
  const chosen = best as (typeof parsed)[number] | null
  if (!chosen) return { status: "unavailable", model: null, from: wanted, available: ids }
  let substitute = chosen.id
  if (want.effort) {
    const sameEffort = `${chosen.base}[${want.effort}]`
    const baseIsBare = parsed.filter((p) => p.base === chosen.base).every((p) => p.effort === null)
    if (ids.includes(sameEffort) || baseIsBare) substitute = sameEffort
  }
  return { status: "substituted", model: substitute, from: wanted, available: ids }
}

export type CatalogLoader = (input: { provider: string }) => Promise<SubagentCatalog>

/** Look the provider up and check; a catalog failure is `unchecked`, never a refusal. */
export async function checkTaskModel(
  provider: string,
  model: string | null | undefined,
  loadCatalog: CatalogLoader,
): Promise<ModelCheck> {
  const wanted = model?.trim() || null
  if (!wanted) return { status: "ok", model: null }
  try {
    const catalog = await loadCatalog({ provider })
    return checkModelAgainstCatalog(wanted, catalog.providers.find((entry) => entry.id === provider))
  } catch (error) {
    return { status: "unchecked", model: wanted, reason: error instanceof Error ? error.message : String(error) }
  }
}

export function modelUnavailableMessage(model: string, providerLabel: string): string {
  return `Model "${model}" is not available in the current ${providerLabel} catalog`
}

/** The note a substituted turn/response carries (task chat prompt, API notice). */
export function modelSubstitutionNotice(from: string, to: string): string {
  return `Model "${from}" is no longer available; this task now runs on "${to}".`
}

/** Default catalog loader (lazy: keeps provider runtimes out of pure imports). */
export const defaultCatalogLoader: CatalogLoader = async ({ provider }) => {
  const { getSubagentCatalog } = await import("../subagents/catalog")
  return getSubagentCatalog({ provider })
}
