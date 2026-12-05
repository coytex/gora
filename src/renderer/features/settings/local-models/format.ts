import type { Translate } from "../../../../shared/i18n"

const KB = 1024
const MB = KB * 1024
const GB = MB * 1024

/** «18,6 ГБ», «850 МБ», «12 КБ». */
export function formatBytes(t: Translate, bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0
  if (safe >= GB) return t("localModels.units.gb", { value: (safe / GB).toFixed(1) })
  if (safe >= MB) return t("localModels.units.mb", { value: String(Math.round(safe / MB)) })
  return t("localModels.units.kb", { value: String(Math.round(safe / KB)) })
}

/** «1 ч 5 мин», «12 мин», «40 с». */
export function formatDuration(t: Translate, seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  if (total >= 3600) return `${t("localModels.units.h", { value: String(Math.floor(total / 3600)) })} ${t("localModels.units.min", { value: String(Math.floor((total % 3600) / 60)) })}`
  if (total >= 60) return t("localModels.units.min", { value: String(Math.ceil(total / 60)) })
  return t("localModels.units.sec", { value: String(total) })
}

/** Share of the work done, 0–100. */
export function percentOf(done: number, total: number): number {
  return total > 0 ? Math.min(100, Math.max(0, Math.round((done / total) * 100))) : 0
}

/** Billions of parameters for display: «30,5», «3». */
export function formatBillions(value: number): string {
  return value >= 10 ? String(Math.round(value)) : String(Math.round(value * 10) / 10).replace(".", ",")
}
