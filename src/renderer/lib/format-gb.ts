import type { Translate } from "../../shared/i18n"

/** The BCP 47 tag of the language the translator speaks («ru-RU»), so numbers follow the screen's language. */
const localeOf = (t: Translate) => t("serverInstaller.common.numberLocale")

/**
 * Gigabytes as a person reads them: the language's own separators and a whole number («8», not «7.7»): a server with
 * 7.7 GB must not look as if it fell short of «нужно 8 ГБ». The exact value stays in the details.
 */
export function formatGb(t: Translate, value: unknown, options: { needed?: number } = {}): string {
  const n = typeof value === "number" ? value : Number(String(value ?? "").replace(",", "."))
  if (!Number.isFinite(n)) return String(value ?? "")
  const whole = Math.round(n)
  // Rounding must never hide a shortfall: when the rounded figure reaches the needed one but the real one does not, show a decimal.
  const decimals = options.needed !== undefined && whole >= options.needed && n < options.needed ? 1 : 0
  return new Intl.NumberFormat(localeOf(t), { maximumFractionDigits: decimals, minimumFractionDigits: decimals }).format(decimals ? n : whole)
}

/** One decimal when the number is not whole («1,4»), for sizes that are an estimate (the server image). */
export function formatGbDecimal(t: Translate, value: number): string {
  return new Intl.NumberFormat(localeOf(t), { maximumFractionDigits: 1 }).format(value)
}
