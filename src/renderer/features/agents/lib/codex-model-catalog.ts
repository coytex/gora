import { translate } from "../../../lib/i18n"
import type { CodexThinkingLevel } from "./models"

export interface CodexCatalogModel { id: string; name: string }
export interface CodexModelOption extends CodexCatalogModel { thinkings: CodexThinkingLevel[] }

/** ACP model IDs are opaque. Resolve old separate effort only against real IDs. */
export function resolveCodexModelId(
  selected: string | null | undefined,
  thinking: string,
  models: readonly CodexCatalogModel[],
  defaultModelId?: string | null,
): string {
  const saved = selected?.trim() ?? ""
  if (!saved) return models.some(model => model.id === defaultModelId) ? defaultModelId! : ""
  if (models.some(model => model.id === saved)) return saved
  const legacy = `${saved}/${thinking}`
  return models.some(model => model.id === legacy) ? legacy : saved
}

export function selectedCodexModel(
  selected: string | null | undefined,
  thinking: string,
  models: readonly CodexCatalogModel[],
  defaultModelId?: string | null,
) {
  const id = resolveCodexModelId(selected, thinking, models, defaultModelId)
  const model = models.find(item => item.id === id)
  return { id, name: model?.name ?? (id || translate("chat.codexCatalog.defaultInCodex")), thinkings: [] as CodexThinkingLevel[], available: Boolean(model) }
}

/** Old visibility preferences hid a base model before ACP exposed exact effort IDs. */
function legacyCodexBase(id: string) { return /^(.*)\/(low|medium|high|xhigh)$/.exec(id)?.[1] }

export function isCodexModelHidden(id: string, hidden: readonly string[]): boolean {
  const base = legacyCodexBase(id)
  return hidden.includes(id) || Boolean(base && hidden.includes(base))
}

export function toggleCodexModelVisibility(hidden: readonly string[], id: string, models: readonly CodexCatalogModel[]): string[] {
  const base = legacyCodexBase(id)
  if (base && hidden.includes(base)) {
    // Expand the old aggregate preference before making this variant visible.
    return [...new Set([
      ...hidden.filter(value => value !== base && value !== id),
      ...models.filter(model => model.id !== id && legacyCodexBase(model.id) === base).map(model => model.id),
    ])]
  }
  return hidden.includes(id) ? hidden.filter(value => value !== id) : [...hidden, id]
}

export function visibleCodexModels(models: readonly CodexCatalogModel[], hidden: readonly string[]): CodexModelOption[] {
  return models.filter(model => !isCodexModelHidden(model.id, hidden)).map(model => ({ ...model, thinkings: [] }))
}
