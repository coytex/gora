import { ACP_SPECS } from "../acp-agents/specs"
import { isOpenAICompatibleProviderId } from "../../../shared/openai-compatible"
import type { SubagentCatalog, SubagentCatalogEntry } from "../../../shared/subagent-selection"

/**
 * Which provider takes the work when the default one cannot (usage limit hit,
 * not connected). Pure: callers load the catalog (usage-limits state is already
 * folded into each entry's `limited` / `state`).
 */

/** Subscription engines in the order the owner falls back to, then the paid-per-token and local ones. */
export const FALLBACK_ORDER: readonly string[] = [...new Set(["claude-code", "kimi", "codex", "cursor", ...ACP_SPECS.map(spec => spec.providerId)])]

/** Providers a Task child cannot start on: not connected, switched off, or stopped on a usage limit a run failed on. */
export function isUsableEntry(entry: SubagentCatalogEntry): boolean {
  return entry.codingSubagentSupported && entry.available && !(entry.limited && !entry.limited.advisory)
}

export interface RoutingOptions {
  /** API agents (`openai:<id>`) run only as Task children; project tasks do not take them. */
  includeApiAgents: boolean
}

function candidates(catalog: SubagentCatalog, options: RoutingOptions): SubagentCatalogEntry[] {
  return catalog.providers.filter(entry => options.includeApiAgents || !isOpenAICompatibleProviderId(entry.id))
}

/** The usable providers other than `excludeId`, as «id (label: status)» for an error an agent can act on. */
export function describeUsable(catalog: SubagentCatalog, excludeId: string, options: RoutingOptions): string {
  const usable = candidates(catalog, options).filter(entry => entry.id !== excludeId && isUsableEntry(entry))
  if (!usable.length) return "No other provider is usable now"
  return `Usable now: ${usable.map(entry => `${entry.id} (${entry.label}: ${entry.status ?? "available"})`).join("; ")}`
}

/** Why nothing starts on `entry`, and what does. */
export function refusalFor(entry: SubagentCatalogEntry, catalog: SubagentCatalog, options: RoutingOptions): string {
  const why = entry.limited && !entry.limited.advisory ? `is ${entry.limited.text}`
    : !entry.configured ? `is not configured${entry.detail ? ` (${entry.detail})` : ""}`
    : `is unavailable${entry.detail ? ` (${entry.detail})` : ""}`
  return `${entry.label} (${entry.id}) ${why}. Nothing was started on it. Choose another provider. ${describeUsable(catalog, entry.id, options)}.`
}

/**
 * The next usable provider for a defaulted choice: `preferred` ids first (the parent's own engine, the
 * configured default's neighbours), then the built-in fallback order, then whatever else is usable.
 */
export function pickFallback(catalog: SubagentCatalog, preferred: ReadonlyArray<string | null | undefined>, excludeId: string, options: RoutingOptions): SubagentCatalogEntry | null {
  const pool = candidates(catalog, options).filter(entry => entry.id !== excludeId && isUsableEntry(entry))
  const order = [...preferred.filter((id): id is string => !!id), ...FALLBACK_ORDER]
  for (const id of order) {
    const found = pool.find(entry => entry.id === id)
    if (found) return found
  }
  return pool[0] ?? null
}

/** «Codex is limited until … → using Kimi CLI»: what a defaulted Task or task is told when it was moved. */
export function fallbackNote(from: SubagentCatalogEntry, to: SubagentCatalogEntry): string {
  return `${from.label} (${from.id}) is ${from.limited && !from.limited.advisory ? from.limited.text : "not usable now"}; the default was replaced by ${to.label} (${to.id}), which runs it with its own default model.`
}
