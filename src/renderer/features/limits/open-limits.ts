import { appStore } from "../../lib/jotai-store"

/**
 * Settings → ИИ → Лимиты. The settings state is loaded on first use, so chat
 * transports (which import this through the limit-error handler) stay free
 * of the settings atoms.
 */
/** Settings → ИИ → Провайдеры (keys, balance, models). */
export function openProviderSettings(): void {
  void import("../settings/settings-state").then(({ openSettingsRouteAtom }) => appStore.set(openSettingsRouteAtom, { group: "ai", section: "providers" }))
}

export function openLimitsSettings(): void {
  void import("../settings/settings-state").then(({ openSettingsRouteAtom }) => appStore.set(openSettingsRouteAtom, { group: "ai", section: "providers", anchor: "limits" }))
}
