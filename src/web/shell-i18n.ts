/**
 * Texts of the web shell (sign-in page, install and update banners). They run before the app, so this carries only
 * the small `webShell` namespace of ru and en instead of every language pack; other languages read English until a
 * per-namespace loader exists. The language: the one chosen in Settings on this browser (`gora:locale`), else the
 * browser's own.
 */
import { createTranslator, isLocale, localeFromTag, type Locale, type Params } from "../shared/i18n"
import { webShell as en } from "../shared/i18n/locales/en/webShell"
import { webShell as ru } from "../shared/i18n/locales/ru/webShell"

const translateIn = createTranslator({ ru: { webShell: ru }, en: { webShell: en } })

export function shellLocale(): Locale {
  try {
    const saved = JSON.parse(localStorage.getItem("gora:locale") ?? "null")
    if (isLocale(saved)) return saved
  } catch { /* no storage or not JSON: follow the browser */ }
  return localeFromTag(typeof navigator === "undefined" ? null : navigator.language)
}

/** `ts("login.title")`: a webShell text in the current language. */
export const ts = (key: string, params?: Params): string => translateIn(shellLocale(), `webShell.${key}`, params)
