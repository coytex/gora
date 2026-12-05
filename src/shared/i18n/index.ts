/**
 * Language packs: every user-facing string lives in `locales/<locale>/<namespace>.ts`
 * and is looked up by key (`t("files.viewer.back")`). Russian is the source
 * language; each English namespace is typed against the Russian one, so a key
 * missing in either language fails typecheck.
 *
 * Values are plain strings with `{name}` placeholders, or plural forms
 * (`{ one, few, many, other }`) chosen by the `count` param through
 * Intl.PluralRules. The same translator serves the renderer
 * (src/renderer/lib/i18n.ts) and the main process / server.
 */
import { adaptToPlatform } from "./locales/platform-vocabulary"

/**
 * Every interface language. Russian is the source, English the second complete pack; the rest are translated
 * into `translations/<locale>.json` (flat key -> text, see scripts/i18n-export.mjs) and loaded on demand.
 */
export const LOCALES = ["ru", "en", "de", "fr", "es", "it", "pt", "pl", "nl", "uk", "cs", "sv"] as const
export type Locale = (typeof LOCALES)[number]
export const DEFAULT_LOCALE: Locale = "ru"

export interface LocaleMeta {
  /** BCP 47 tag for Intl (dates, numbers, plural rules, collation). */
  tag: string
  /** The language named in itself, for the picker. */
  native: string
  /** Shown to users in the picker and picked by "system"; false until the translation is complete enough. */
  released: boolean
}
export const LOCALE_META: Record<Locale, LocaleMeta> = {
  // i18n-ignore: a language is named in itself
  ru: { tag: "ru-RU", native: "Русский", released: true },
  en: { tag: "en-US", native: "English", released: true },
  de: { tag: "de-DE", native: "Deutsch", released: true },
  fr: { tag: "fr-FR", native: "Français", released: true },
  es: { tag: "es-ES", native: "Español", released: true },
  it: { tag: "it-IT", native: "Italiano", released: true },
  /** pt-PT for now; pt-BR is a later variant (add "pt-BR" to LOCALES, localeFromTag maps the region). */
  pt: { tag: "pt-PT", native: "Português", released: true },
  pl: { tag: "pl-PL", native: "Polski", released: true },
  nl: { tag: "nl-NL", native: "Nederlands", released: true },
  // i18n-ignore: a language is named in itself
  uk: { tag: "uk-UA", native: "Українська", released: true },
  cs: { tag: "cs-CZ", native: "Čeština", released: true },
  sv: { tag: "sv-SE", native: "Svenska", released: true },
}
/** Complete packs written in code (typed against each other); every other locale is a JSON translation. */
export const SOURCE_LOCALES: readonly Locale[] = ["ru", "en"]
export const releasedLocales = (): Locale[] => LOCALES.filter((l) => LOCALE_META[l].released)

/** Lookup order for a missing key: the locale itself, then English (Russian speakers: Russian), then Russian. */
export function fallbackChain(locale: Locale): Locale[] {
  // A locale that is not one of ours (an unset store in a test, a stale value) reads Russian, the source language, as before.
  if (locale === "ru" || !isLocale(locale)) return ["ru"]
  if (locale === "en") return ["en", "ru"]
  return [locale, "en", "ru"]
}

/** Plural forms: Russian uses one/few/many, English one/other. `other` is the fallback. */
export interface PluralForms { zero?: string; one?: string; two?: string; few?: string; many?: string; other: string }
export type MessageValue = string | PluralForms
export interface Catalog { [key: string]: MessageValue | Catalog }
/** The shape another language must match: same keys, any text. */
export type Messages<T> = { [K in keyof T]: T[K] extends string ? string : T[K] extends PluralForms ? PluralForms : Messages<T[K]> }
export type Params = Record<string, string | number | null | undefined>
export type Translate = (key: string, params?: Params) => string

/** BCP 47 tag for Intl (dates, numbers, collation). */
export const intlLocale = (locale: Locale): string => LOCALE_META[locale].tag

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value)
}

/**
 * Picks a supported locale from a system language tag ("de-AT" → de). A language that is not released yet
 * keeps its old answer: Belarusian, Kazakh and (until its pack ships) Ukrainian read Russian, anything else English.
 */
export function localeFromTag(tag: string | null | undefined): Locale {
  const primary = tag?.trim().toLowerCase().split(/[-_]/)[0]
  if (primary && isLocale(primary) && LOCALE_META[primary].released) return primary
  return primary && /^(ru|be|uk|kk)$/.test(primary) ? "ru" : "en"
}

const isPlural = (value: unknown): value is PluralForms =>
  typeof value === "object" && value !== null && typeof (value as PluralForms).other === "string"

function lookup(catalog: Catalog, key: string): MessageValue | undefined {
  let node: MessageValue | Catalog | undefined = catalog
  for (const part of key.split(".")) {
    if (!node || typeof node !== "object" || isPlural(node)) return undefined
    node = (node as Catalog)[part]
  }
  return typeof node === "string" || isPlural(node) ? node : undefined
}

const pluralRules = new Map<Locale, Intl.PluralRules>()
function pluralForm(locale: Locale, forms: PluralForms, count: number): string {
  let rules = pluralRules.get(locale)
  if (!rules) { rules = new Intl.PluralRules(intlLocale(locale)); pluralRules.set(locale, rules) }
  const category = rules.select(count) as keyof PluralForms
  return forms[category] ?? forms.other
}

function interpolate(locale: Locale, text: string, params: Params | undefined): string {
  if (!params) return text
  return text.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name]
    if (value === undefined || value === null) return match
    return typeof value === "number" ? value.toLocaleString(intlLocale(locale)) : value
  })
}

const warned = new Set<string>()

export interface TranslatorOptions {
  /**
   * The platform the window runs on (win32, linux, darwin). Given, the translator prefers a platform variant of a
   * key (`key@win32`, `key@linux`, `key@other` for every platform but the Mac) and rewrites the Mac words of the
   * rest (see platform-vocabulary.ts). Left out (server, main process, tests) the packs read as written.
   */
  platform?: () => string | undefined
}

/** A translator over the given catalogs; a key missing in a locale falls back to English (see fallbackChain), then Russian, then the key itself. */
export function createTranslator(catalogs: Partial<Record<Locale, Catalog>>, options: TranslatorOptions = {}) {
  const find = (locale: Locale, key: string, platform: string | undefined): { value: MessageValue | undefined; variant: boolean } => {
    for (const l of fallbackChain(locale)) {
      const c = catalogs[l]
      if (!c) continue
      if (platform && platform !== "darwin") {
        const variant = lookup(c, `${key}@${platform}`) ?? lookup(c, `${key}@other`)
        if (variant !== undefined) return { value: variant, variant: true }
      }
      const value = lookup(c, key)
      if (value !== undefined) return { value, variant: false }
    }
    return { value: undefined, variant: false }
  }
  return function translate(locale: Locale, key: string, params?: Params): string {
    const platform = options.platform?.()
    const { value, variant } = find(locale, key, platform)
    if (value === undefined) {
      if (!warned.has(key)) { warned.add(key); console.warn(`[i18n] missing key «${key}»`) }
      return key
    }
    const raw = typeof value === "string" ? value : pluralForm(locale, value, Number(params?.count ?? 0))
    const text = variant ? raw : adaptToPlatform(locale, platform, raw)
    return interpolate(locale, text, params)
  }
}

/** Every key path of a catalog ("files.viewer.back"), for tests. */
export function catalogKeys(catalog: Catalog, prefix = ""): string[] {
  const out: string[] = []
  for (const [name, value] of Object.entries(catalog)) {
    const path = prefix ? `${prefix}.${name}` : name
    if (typeof value === "string" || isPlural(value)) out.push(path)
    else out.push(...catalogKeys(value, path))
  }
  return out
}
