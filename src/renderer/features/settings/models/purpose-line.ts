/**
 * Plain-language lines of Settings → Models: what a purpose runs on and where
 * that comes from, why a choice can't run and what runs instead. Pure, so
 * desktop copy stays testable; the reasons and fallbacks come from the server.
 */
import {
  choiceLabel,
  modelEffortLabel,
  type EffectiveSource,
  type ModelCatalog,
  type ModelChoice,
  type ModelPurpose,
} from "../../../../shared/model-config"
import { translate } from "../../../lib/i18n"

type CatalogProvider = ModelCatalog["providers"][number]

export type PurposeEffective = {
  choice: ModelChoice | null
  source: EffectiveSource
  usable?: boolean
  reason?: string | null
  fallback?: string | null
}

/** "Claude Opus · Deep", "My server" (or "lfm2-8b (My server)" when the connection has several) — a local model has no effort. */
export function describeChoice(choice: ModelChoice, catalog: ModelCatalog | null): string {
  const provider = catalog?.providers.find((p) => p.id === choice.provider)
  if (provider?.kind === "local") {
    const model = choice.model ?? provider.defaultModel ?? null
    // One name: the connection's own model is the connection («Мой сервер»), not «lfm2-8b (Мой сервер)».
    if (!model || model === provider.defaultModel) return provider.label
    return `${model} (${provider.label})`
  }
  const model = choice.model ? provider?.models.find((m) => m.id === choice.model) : null
  if (model) return `${model.name} · ${modelEffortLabel(choice.effort, translate)}`
  return choiceLabel(choice, provider?.label, translate)
}

/** Where the purpose's model comes from, for a row without its own choice. */
export function purposeSourceLine(purpose: ModelPurpose, resolved: PurposeEffective | null | undefined, catalog: ModelCatalog | null): string {
  if (!resolved || !resolved.choice) return translate(`settings.models.purposeLine.legacy.${purpose}`)
  const what = describeChoice(resolved.choice, catalog)
  if (resolved.source === "purpose") return translate("settings.models.purposeLine.own", { what })
  if (resolved.source === "builtin") return translate("settings.models.purposeLine.builtin", { what })
  return translate("settings.models.purposeLine.default", { what })
}

/** A warning (can't run → what runs instead) and a note (the fallback of a working non-Claude choice). */
export function purposeStatus(purpose: ModelPurpose, resolved: PurposeEffective | null | undefined): { warning: string | null; note: string | null } {
  if (!resolved?.choice) return { warning: null, note: null }
  if (resolved.usable === false) {
    const reason = resolved.reason ?? translate("settings.models.purposeLine.notWorking")
    return { warning: resolved.fallback ? translate("settings.models.purposeLine.willUse", { reason, fallback: resolved.fallback }) : reason, note: null }
  }
  if (purpose === "oneshot" && resolved.choice.provider !== "claude-code") return { warning: null, note: translate("settings.models.purposeLine.claudeFallback") }
  return { warning: null, note: null }
}

/** Why a provider can't be picked for a purpose (shown in the provider list). */
export function purposeUnsupported(purpose: ModelPurpose, provider: CatalogProvider): string {
  if (purpose === "tasks" && provider.kind === "local") return translate("settings.models.purposeLine.unsupportedTasksLocal")
  if (purpose === "oneshot") return translate("settings.models.purposeLine.unsupportedOneshot")
  return translate("settings.models.purposeLine.unsupported")
}

/** The «no model» item of a provider: a local connection runs its default model. */
export function defaultModelLabel(provider: CatalogProvider | undefined): { title: string; hint: string } {
  if (provider?.defaultModel) return { title: translate("settings.models.purposeLine.connectionModel", { model: provider.defaultModel }), hint: translate("settings.models.purposeLine.connectionModelHint") }
  return { title: translate("settings.models.purposeLine.providerDefault"), hint: translate("settings.models.purposeLine.providerDefaultHint") }
}
