import { translate } from "../../../lib/i18n"
import type { LegacySubagentSnapshot } from "../../../../shared/subagent-selection"
import type { ProviderAvailabilitySnapshot } from "../../../../shared/provider-policy"
import { appStore } from "../../../lib/jotai-store"
import { getProfileKey } from "../../../lib/runtime-target"
import { trpcClient } from "../../../lib/trpc"
import { defaultSubagentProviderAtom, defaultSubagentModelIdAtom, defaultSubagentCodexModelIdAtom, defaultSubagentCodexThinkingAtom, defaultSubagentCursorModelIdAtom } from "../../../lib/atoms"
import type { CodexCatalogModel } from "./codex-model-catalog"

export interface LegacySubagentPreferences {
  profileKey: string; provider: string; claudeModel: string; codexModel: string; codexThinking: string; cursorModel: string
}
/** Read once at a real send boundary; no preference write or automatic import. */
export function captureLegacySubagentSelection(): LegacySubagentPreferences {
  return {
    profileKey: getProfileKey(), provider: appStore.get(defaultSubagentProviderAtom),
    claudeModel: appStore.get(defaultSubagentModelIdAtom), codexModel: appStore.get(defaultSubagentCodexModelIdAtom),
    codexThinking: appStore.get(defaultSubagentCodexThinkingAtom), cursorModel: appStore.get(defaultSubagentCursorModelIdAtom),
  }
}
export function serializeLegacySubagentSelection(preferences: LegacySubagentPreferences, context: { customModel?: string | null; codexModels?: readonly CodexCatalogModel[] } = {}): LegacySubagentSnapshot {
  const stored = (value: string | null | undefined) => value === "" || value == null ? null : value
  let model: string | null = null
  if (preferences.provider === "claude-code") model = stored(preferences.claudeModel)
  else if (preferences.provider === "codex") {
    model = stored(preferences.codexModel)
    const models = context.codexModels ?? []
    const legacy = `${model}/${preferences.codexThinking}`
    if (model && !models.some(item => item.id === model) && models.some(item => item.id === legacy)) model = legacy
  }
  else if (preferences.provider === "cursor") {
    const selected = stored(preferences.cursorModel)
    model = !selected || selected === "auto" || selected === "default" ? "default[]" : selected
  } else if (preferences.provider === "opencode" || preferences.provider === "qwen") model = stored(context.customModel)
  return { profileKey: preferences.profileKey, provider: preferences.provider, model }
}
export function assertLegacySubagentProfile(snapshot: Pick<LegacySubagentSnapshot, "profileKey">): void {
  if (snapshot.profileKey !== getProfileKey()) throw new Error(translate("chat.legacy.profileChanged"))
}
export async function prepareLegacySubagentSelection(preferences: LegacySubagentPreferences, availability: Pick<ProviderAvailabilitySnapshot, "customModel">): Promise<LegacySubagentSnapshot> {
  let codexModels: readonly CodexCatalogModel[] = []
  if (preferences.provider === "codex" && preferences.codexModel && !preferences.codexModel.includes("/")) {
    try { codexModels = (await trpcClient.codex.models.query()).models } catch { /* preserve the saved opaque ID; runtime validates it */ }
  }
  assertLegacySubagentProfile(preferences)
  return serializeLegacySubagentSelection(preferences, { codexModels, customModel: availability.customModel?.model })
}
