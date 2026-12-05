import { translate } from "../../../lib/i18n"
import { isReasoningLevel, modelDisplayName, parseModelVariant, reasoningLevelLabel } from "../../../../shared/model-config"

const LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const

/**
 * A catalog id's own level, named as everywhere else («Средний» for `medium`,
 * «Ультракод» for a Codex `[ultra]` id). Not the Settings words: there
 * «Глубоко» means the deepest variant (`xhigh`), not `high`. An id without a
 * level runs at the provider's own default.
 */
export function reasoningLabel(level: string | null | undefined): string {
  if (!level) return reasoningLevelLabel(null, translate)
  if (level === "ultra") return translate("shared.model.ultra.label")
  return isReasoningLevel(level) ? reasoningLevelLabel(level, translate) : level
}

export type ModelFamily<T extends { id: string; name: string }> = {
  base: string
  name: string
  /** From light to deep; `level` is null for the plain id. */
  variants: Array<{ level: string | null; model: T }>
}

const levelRank = (level: string | null) => (level === null ? -1 : (LEVELS as readonly string[]).indexOf(level))

/**
 * Codex catalogs put the reasoning level inside each exact id
 * (`gpt-6.1-sol[high]`, `gpt-5.3-codex/high`): one family per base model, so
 * the model list shows each model once and the levels go to their own control.
 * Null when the ids cannot be split unambiguously — keep the flat list then.
 */
export function groupModelFamilies<T extends { id: string; name: string }>(models: readonly T[]): ModelFamily<T>[] | null {
  const families = new Map<string, ModelFamily<T>>()
  for (const model of models) {
    const variant = parseModelVariant(model.id)
    if (variant.thinking || variant.fast) return null
    const family = families.get(variant.base)
    if (!family) {
      // Catalog names carry the level too («6 Luna (minimal)»); the family is named without it.
      const name = modelDisplayName(model.id, model.name.replace(/\s*\((?:none|minimal|low|medium|high|xhigh|max|ultra)\)\s*$/i, ""), translate)
      families.set(variant.base, { base: variant.base, name, variants: [{ level: variant.effort, model }] })
    } else if (family.variants.some((v) => v.level === variant.effort)) {
      return null
    } else {
      family.variants.push({ level: variant.effort, model })
    }
  }
  for (const family of families.values()) family.variants.sort((a, b) => levelRank(a.level) - levelRank(b.level))
  return [...families.values()]
}

/**
 * The family's variant at `level`, else its medium, plain or lightest one: switching models keeps the level when it can.
 * `ultra` (multi-agent, highest usage) is never a fallback: only an explicit «Ультракод» picks it.
 */
export function familyVariant<T extends { id: string; name: string }>(family: ModelFamily<T>, level: string | null | undefined): T {
  const at = (wanted: string | null) => family.variants.find((v) => v.level === wanted)?.model
  const plain = family.variants.filter((v) => v.level !== "ultra")
  return at(level ?? null) ?? at("medium") ?? at(null) ?? plain[0]?.model ?? family.variants[0]!.model
}

/**
 * Self-hosted endpoints — this server's containers (`http://lfm25-24b:8080/v1`),
 * localhost, the LAN or a tailnet. The picker shows them together as «Свои модели».
 */
export function isLocalEndpoint(baseUrl: string): boolean {
  let host: string
  try {
    host = new URL(baseUrl).hostname.toLowerCase()
  } catch {
    return false
  }
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1)
  if (host === "localhost" || /\.(localhost|local|internal|lan|home\.arpa)$/.test(host)) return true
  if (host === "::1" || /^f[cd][0-9a-f]{0,2}:/.test(host) || /^fe[89ab][0-9a-f]?:/.test(host)) return true
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/)
  if (v4) {
    const a = Number(v4[1])
    const b = Number(v4[2])
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
  }
  // A single-label name is a container or LAN host (qwen38-27b), never a public API.
  return !host.includes(".") && !host.includes(":")
}
