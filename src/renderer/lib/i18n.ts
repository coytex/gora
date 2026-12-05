/**
 * The interface language in the renderer.
 *
 *   const t = useT()            // in components: re-renders when the language changes
 *   t("common.back")
 *   t("<namespace>.<key>", { count: 3 })   // plural forms pick by count
 *   formatDate(ms, opts)        // dates and numbers in the current language
 *
 * Outside React (toasts in callbacks, stores) use `translate()`, which reads
 * the current language at call time. Never translate at module scope: the
 * result would not follow a language change.
 *
 * The preference ("system" | any Locale) is per device (localStorage
 * `gora:locale`). `GORA_UI_LANG=en|ru` (exposed by the preload as
 * `desktopApi.uiLang`) overrides it, e.g. for demo recordings.
 */
import { atom, useAtomValue } from "jotai"
import { atomWithStorage } from "jotai/utils"
import { useMemo } from "react"
import { catalogs } from "../../shared/i18n/catalogs"
import { createTranslator, intlLocale, isLocale, localeFromTag, type Locale, type Params, type Translate } from "../../shared/i18n"
import { isLocaleLoaded, loadLocale } from "../../shared/i18n/load"
import { appStore } from "./jotai-store"

export type LocalePreference = "system" | Locale

const forced = (): Locale | null => {
  if (typeof window === "undefined") return null
  const lang = (window as { desktopApi?: { uiLang?: string } }).desktopApi?.uiLang
  return isLocale(lang) ? lang : null
}

export const localePreferenceAtom = atomWithStorage<LocalePreference>("gora:locale", "ru", undefined, { getOnInit: true })

export function resolveLocale(preference: LocalePreference): Locale {
  const override = forced()
  if (override) return override
  if (preference === "system") return localeFromTag(typeof navigator === "undefined" ? null : navigator.language)
  return preference
}

export const localeAtom = atom<Locale>((get) => resolveLocale(get(localePreferenceAtom)))

/** Windows and Linux read the packs without the Mac words: «на этом компьютере», «Показать в Проводнике», Ctrl instead of ⌘. */
const runningPlatform = (): string | undefined => (typeof window === "undefined" ? undefined : (window as { desktopApi?: { platform?: string } }).desktopApi?.platform)
const translateIn = createTranslator(catalogs, { platform: runningPlatform })

/** The current language (for code outside React). */
export const currentLocale = (): Locale => appStore.get(localeAtom)

/** Translate with the current language, read at call time. */
export const translate: Translate = (key, params) => translateIn(currentLocale(), key, params)

/** Bumped when a translated locale finishes loading, so `t` re-renders onto the new texts. */
const catalogVersionAtom = atom(0)
const ensureLoaded = (locale: Locale): void => {
  if (isLocaleLoaded(locale)) return
  void loadLocale(locale).then(() => appStore.set(catalogVersionAtom, (v) => v + 1))
}

export function useLocale(): Locale {
  return useAtomValue(localeAtom, { store: appStore })
}

/** `t` for the current language; components using it re-render on a language change. */
export function useT(): Translate {
  const locale = useLocale()
  const version = useAtomValue(catalogVersionAtom, { store: appStore })
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `version` re-creates `t` once the locale's texts have loaded
  return useMemo<Translate>(() => (key: string, params?: Params) => translateIn(locale, key, params), [locale, version])
}

/** The BCP 47 tag for Intl APIs ("ru-RU", "de-DE", ...). */
export const currentIntlLocale = (): string => intlLocale(currentLocale())
export function useIntlLocale(): string {
  return intlLocale(useLocale())
}

/** Date and time in the current language. */
export function formatDate(value: number | Date, options?: Intl.DateTimeFormatOptions, locale = currentLocale()): string {
  return new Date(value).toLocaleString(intlLocale(locale), options)
}
export function formatNumber(value: number, options?: Intl.NumberFormatOptions, locale = currentLocale()): string {
  return value.toLocaleString(intlLocale(locale), options)
}

// <html lang> follows the language (screen readers, hyphenation, spell check).
if (typeof document !== "undefined") {
  const apply = () => {
    document.documentElement.lang = currentLocale()
    // The splash in index.html is static (no language before JS): label it from the language packs.
    document.querySelector(".loading-logo")?.setAttribute("aria-label", translate("shared.app.loading"))
  }
  apply()
  ensureLoaded(currentLocale())
  appStore.sub(localeAtom, () => { apply(); ensureLoaded(currentLocale()) })
}
