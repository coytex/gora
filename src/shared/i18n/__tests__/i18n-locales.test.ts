/**
 * The multi-language layer: locale list and fallback, translated packs loaded from JSON, and the i18n-check report.
 *
 * Failing here: ru/en completeness (catalogs.test.ts has the key-by-key checks), broken translation files
 * (unknown keys, wrong placeholders) and the layer's own behaviour. NOT failing: missing translations — those only
 * print a coverage table, so a branch can add keys in ru and en first (run `node scripts/i18n-check.mjs`).
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { compareLocale, compareSources, flatten, pluralCategories } from "../../../../scripts/i18n-check-core.mjs"
import { catalogs } from "../catalogs"
import { createTranslator, fallbackChain, intlLocale, isLocale, LOCALE_META, LOCALES, localeFromTag, SOURCE_LOCALES, type Locale } from "../index"
import { loadLocale, unflatten } from "../load"

const translations = (locale: string): Record<string, unknown> => JSON.parse(readFileSync(join(__dirname, "../translations", `${locale}.json`), "utf8"))
const ru = flatten(catalogs.ru)
const en = flatten(catalogs.en)

describe("locale list", () => {
  it("knows the European set, each with its own BCP 47 tag and native name", () => {
    expect([...LOCALES].sort()).toEqual(["cs", "de", "en", "es", "fr", "it", "nl", "pl", "pt", "ru", "sv", "uk"])
    for (const locale of LOCALES) {
      expect(LOCALE_META[locale].native.length).toBeGreaterThan(1)
      expect(intlLocale(locale)).toMatch(/^[a-z]{2}-[A-Z]{2}$/)
    }
    expect(intlLocale("pt")).toBe("pt-PT")
    expect(isLocale("de")).toBe(true)
    expect(isLocale("tr")).toBe(false)
  })

  it("has a translation file and a catalog slot for every translated locale", () => {
    for (const locale of LOCALES.filter((l) => !SOURCE_LOCALES.includes(l))) {
      expect(typeof translations(locale)).toBe("object")
      expect(catalogs[locale]).toBeDefined()
    }
  })

  it("keeps the old system-language answers until a language is released, then follows it", () => {
    const wasReleased = LOCALE_META.de.released
    const ukReleased = LOCALE_META.uk.released
    try {
      expect(localeFromTag("ru-RU")).toBe("ru")
      expect(localeFromTag("en-GB")).toBe("en")
      expect(localeFromTag("ja-JP")).toBe("en")
      expect(localeFromTag(null)).toBe("en")
      LOCALE_META.de.released = false
      LOCALE_META.uk.released = false
      expect(localeFromTag("de-AT")).toBe("en")
      expect(localeFromTag("uk-UA")).toBe("ru")
      expect(localeFromTag("be")).toBe("ru")
      LOCALE_META.de.released = true
      LOCALE_META.uk.released = true
      expect(localeFromTag("de-AT")).toBe("de")
      expect(localeFromTag("de_CH")).toBe("de")
      expect(localeFromTag("uk-UA")).toBe("uk")
    } finally {
      LOCALE_META.de.released = wasReleased
      LOCALE_META.uk.released = ukReleased
    }
  })

  it("falls back to English, then Russian", () => {
    expect(fallbackChain("de")).toEqual(["de", "en", "ru"])
    expect(fallbackChain("en")).toEqual(["en", "ru"])
    expect(fallbackChain("ru")).toEqual(["ru"])
    const tr = createTranslator({ ru: { a: { x: "икс", y: "игрек", z: "зет" } }, en: { a: { x: "x", y: "y" } }, de: { a: { x: "ix" } } } as never)
    expect(tr("de", "a.x")).toBe("ix")
    expect(tr("de", "a.y")).toBe("y")
    expect(tr("de", "a.z")).toBe("зет")
    expect(tr("ru", "a.y")).toBe("игрек")
  })
})

describe("translated packs", () => {
  it("picks plural forms and number formats of the language", () => {
    const pack: Partial<Record<Locale, never>> = {}
    const tr = createTranslator({
      ...pack,
      pl: { n: { one: "{count} plik", few: "{count} pliki", many: "{count} plików", other: "{count} pliku" } },
      de: { n: { one: "{count} Datei", other: "{count} Dateien" } },
      fr: { n: { one: "{count} fichier", other: "{count} fichiers" } },
    } as never)
    expect(tr("pl", "n", { count: 1 })).toBe("1 plik")
    expect(tr("pl", "n", { count: 3 })).toBe("3 pliki")
    expect(tr("pl", "n", { count: 12 })).toBe("12 plików")
    expect(tr("de", "n", { count: 2500 })).toBe("2.500 Dateien")
    expect(tr("fr", "n", { count: 0 })).toBe("0 fichier")
    expect(pluralCategories("pl-PL")).toEqual(["few", "many", "one"])
    expect(pluralCategories("de-DE")).toEqual(["one", "other"])
  })

  it("unflattens a flat translation and skips empty (untranslated) entries", () => {
    expect(unflatten({ "a.b": "x", "a.c": "", "d.n": { one: "1", other: "n" }, "e.f": { other: "" } })).toEqual({ a: { b: "x" }, d: { n: { one: "1", other: "n" } } })
  })

  it("loads a locale into the shared catalogs on demand", async () => {
    await loadLocale("de")
    expect(catalogs.de).toBeDefined()
    await loadLocale("ru")
  })

  it("every translation file only has known keys with the placeholders of the English text", () => {
    const problems: string[] = []
    for (const locale of LOCALES.filter((l) => !SOURCE_LOCALES.includes(l))) {
      const report = compareLocale({ locale, tag: LOCALE_META[locale].tag, flat: flatten(translations(locale)), en, ru })
      for (const key of report.extra) problems.push(`${locale}: unknown key ${key}`)
      for (const key of report.placeholders) problems.push(`${locale}: placeholders differ ${key}`)
      // eslint-disable-next-line no-console
      if (report.translated > 0) console.info(`[i18n] ${locale}: ${report.translated}/${report.total} translated, ${report.missing.length} missing`)
    }
    expect(problems).toEqual([])
  })
})

describe("i18n-check", () => {
  it("ru and en are complete: same keys, same placeholders", () => {
    const sources = compareSources(ru, en)
    expect(sources).toEqual({ onlyRu: [], onlyEn: [], placeholders: [] })
  })

  it("reports missing, extra, placeholder, plural and untranslated entries of a locale", () => {
    const e = { "a.hello": "Hello {name}", "a.files": { one: "{count} file", other: "{count} files" }, "a.title": "Settings page", "a.macOnly": "Show in Finder", "a.todo": "Not yet" }
    const r = { "a.hello": "Привет {name}", "a.files": { one: "{count}", few: "", many: "", other: "" }, "a.title": "Настройки", "a.macOnly": "Показать в Finder", "a.todo": "Ещё нет" }
    const report = compareLocale({
      locale: "pl", tag: "pl-PL", en: e as never, ru: r as never,
      flat: { "a.hello": "Cześć {nome}", "a.files": { one: "{count} plik", other: "{count} plików" }, "a.title": "Settings page", "a.macOnly": "Pokaż w Finderze", "zzz.old": "stary" } as never,
    })
    expect(report.missing).toEqual(["a.todo"])
    expect(report.extra).toEqual(["zzz.old"])
    expect(report.placeholders).toEqual(["a.hello"])
    expect(report.plurals.join()).toContain("a.files")
    expect(report.untranslated).toEqual(["a.title"])
    expect(report.platform).toEqual(["a.macOnly"])
    const withVariant = compareLocale({ locale: "pl", tag: "pl-PL", en: { "a.macOnly": "Show in Finder" } as never, ru: {} as never, flat: { "a.macOnly": "Pokaż w Finderze", "a.macOnly@other": "Pokaż w menedżerze plików" } as never })
    expect(withVariant.platform).toEqual([])
  })
})
