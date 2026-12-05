/**
 * The interface language on the main process and the server: error messages,
 * notifications, menus and dialogs come from the same language packs as the
 * renderer (src/shared/i18n).
 *
 *   tm("files.errors.notFound", { name })
 *
 * Gora has one owner, so the language is one setting: the desktop sets it with
 * `i18n.setLocale` (and over IPC for the Mac-side process), and it is kept in
 * `<data>/ui-locale.json` so background work (notifications, scheduled runs)
 * speaks it too. `withLocale` overrides it for one call chain.
 */
import { AsyncLocalStorage } from "node:async_hooks"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { catalogs } from "../../shared/i18n/catalogs"
import { getRuntime } from "../runtime"
import { loadLocale } from "../../shared/i18n/load"
import { createTranslator, DEFAULT_LOCALE, intlLocale, isLocale, type Locale, type Params, type Translate } from "../../shared/i18n"

const scoped = new AsyncLocalStorage<Locale>()
const translateIn = createTranslator(catalogs)
let ownerLocale: Locale | null = null
let storePath: string | null = null

function defaultStorePath(): string | null {
  try {
    // Called lazily: the runtime is set up after this module loads.
    return join(getRuntime().host.paths.data, "ui-locale.json")
  } catch { return null }
}

function load(): Locale {
  if (ownerLocale) return ownerLocale
  storePath ??= defaultStorePath()
  try {
    const saved = storePath ? JSON.parse(readFileSync(storePath, "utf8")) as { locale?: unknown } : null
    ownerLocale = isLocale(saved?.locale) ? saved!.locale as Locale : DEFAULT_LOCALE
  } catch { ownerLocale = DEFAULT_LOCALE }
  void loadLocale(ownerLocale)
  return ownerLocale
}

/** Where the setting is kept (tests, or a runtime with its own data folder). */
export function configureLocaleStore(path: string | null): void {
  storePath = path
  ownerLocale = null
}

/** The owner's interface language, kept across restarts. */
export function setOwnerLocale(locale: Locale): void {
  ownerLocale = locale
  void loadLocale(locale)
  storePath ??= defaultStorePath()
  if (!storePath) return
  try {
    mkdirSync(dirname(storePath), { recursive: true })
    const temp = `${storePath}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify({ locale }))
    renameSync(temp, storePath)
  } catch { /* the language still applies until restart */ }
}

export const ownerUiLocale = (): Locale => load()

/** The language for this call: a `withLocale` scope, else the owner's setting. */
export const currentLocale = (): Locale => scoped.getStore() ?? load()

export function withLocale<T>(locale: Locale, run: () => T): T {
  void loadLocale(locale)
  return scoped.run(locale, run)
}

/** Translate for the main process / server (current language at call time). Never call at module scope. */
export const tm: Translate = (key: string, params?: Params) => translateIn(currentLocale(), key, params)

/** Translate into a given language (e.g. a notification for a device with its own language). */
export const tmIn = (locale: Locale, key: string, params?: Params): string => {
  void loadLocale(locale)
  return translateIn(locale, key, params)
}

export const currentIntlLocale = (): string => intlLocale(currentLocale())
