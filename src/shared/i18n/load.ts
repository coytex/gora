/**
 * Translated locales (everything but ru and en) live in `translations/<locale>.json`: a flat map
 * `"files.viewer.back": "Zurück"` (a plural key holds `{ one, other, ... }`). They load on demand so the
 * renderer and the web shell do not carry ten packs they never show. Empty strings count as "not translated yet"
 * and fall back to English.
 *
 *   await loadLocale("de")   // then translate("de", key) finds the German text
 *
 * Fill them with scripts/i18n-export.mjs (templates) and check them with scripts/i18n-check.mjs.
 */
import { catalogs } from "./catalogs"
import { SOURCE_LOCALES, type Catalog, type Locale, type MessageValue } from "./index"

export type FlatCatalog = Record<string, MessageValue>

const loaders: Partial<Record<Locale, () => Promise<{ default: unknown }>>> = {
  de: () => import("./translations/de.json"),
  fr: () => import("./translations/fr.json"),
  es: () => import("./translations/es.json"),
  it: () => import("./translations/it.json"),
  pt: () => import("./translations/pt.json"),
  pl: () => import("./translations/pl.json"),
  nl: () => import("./translations/nl.json"),
  uk: () => import("./translations/uk.json"),
  cs: () => import("./translations/cs.json"),
  sv: () => import("./translations/sv.json"),
}

const loaded = new Set<Locale>(SOURCE_LOCALES)
const loading = new Map<Locale, Promise<void>>()

/** "a.b.c": text  ->  { a: { b: { c: text } } }. Empty texts are skipped. */
export function unflatten(flat: Record<string, unknown>): Catalog {
  const root: Catalog = {}
  for (const [key, value] of Object.entries(flat)) {
    if (value === "" || value === null || value === undefined) continue
    if (typeof value === "object" && !(typeof (value as { other?: unknown }).other === "string" && (value as { other: string }).other !== "")) continue
    const parts = key.split(".")
    let node = root
    for (const part of parts.slice(0, -1)) {
      const next = node[part]
      if (typeof next === "object" && next !== null && typeof (next as { other?: unknown }).other !== "string") node = next as Catalog
      else { const child: Catalog = {}; node[part] = child; node = child }
    }
    node[parts[parts.length - 1]!] = value as MessageValue
  }
  return root
}

export const isLocaleLoaded = (locale: Locale): boolean => loaded.has(locale)

/** Loads the translation of a locale into `catalogs` (no-op for ru, en and locales already loaded). */
export function loadLocale(locale: Locale): Promise<void> {
  if (loaded.has(locale)) return Promise.resolve()
  const pending = loading.get(locale)
  if (pending) return pending
  const load = loaders[locale]
  if (!load) return Promise.resolve()
  const run = load().then((mod) => {
    catalogs[locale] = unflatten((mod.default ?? {}) as Record<string, unknown>)
    loaded.add(locale)
  }).catch(() => { /* a missing pack reads as English */ }).finally(() => { loading.delete(locale) })
  loading.set(locale, run)
  return run
}
