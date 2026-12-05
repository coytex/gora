#!/usr/bin/env node
/**
 * Language-pack report.
 *
 *   node scripts/i18n-check.mjs [--locale de,fr] [--json] [--unused] [--keys] [--strict]
 *
 * For ru and en (the source packs) it FAILS (exit 1) when the keys, placeholders or texts differ: that is the
 * rule every branch must keep. For the other locales (src/shared/i18n/translations/<locale>.json) it only
 * REPORTS, so a branch can add keys in ru and en first and the translations catch up:
 *   missing        keys with no translation yet (they fall back to English)
 *   extra          keys the sources no longer have
 *   placeholders   {name} differs from the English text
 *   plurals        a plural form the language needs is absent
 *   untranslated   the text equals the English one
 *   platform       a Mac word (Mac, Finder, ⌘) without a key@other variant
 *   unused         (--unused) source keys no code refers to
 * --strict also fails on placeholder and plural errors of the translated locales (use before a release).
 * --keys lists the offending keys instead of counting them.
 */
import { join } from "node:path"
import { compareLocale, compareSources, unusedKeys, flatten } from "./i18n-check-core.mjs"
import { loadFlat, readTranslation, root } from "./i18n-lib.mjs"

const args = process.argv.slice(2)
const flag = (name) => args.includes(`--${name}`)
const value = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }

const { app, ru, en } = await loadFlat()
const only = value("locale")?.split(",")
const targets = app.LOCALES.filter((l) => !app.SOURCE_LOCALES.includes(l) && (!only || only.includes(l)))

const sources = compareSources(ru, en)
const failures = [...sources.onlyRu.map((k) => `only in ru: ${k}`), ...sources.onlyEn.map((k) => `only in en: ${k}`), ...sources.placeholders.map((k) => `placeholders differ ru/en: ${k}`)]

const reports = targets.map((locale) => compareLocale({ locale, tag: app.LOCALE_META[locale].tag, flat: flatten(readTranslation(locale)), en, ru }))
const unused = flag("unused") ? unusedKeys(Object.keys(ru), join(root, "src")) : null

if (flag("json")) {
  console.log(JSON.stringify({ keys: Object.keys(en).length, sources, locales: reports, unused }, null, 2))
} else {
  const n = Object.keys(en).length
  console.log(`i18n: ${n} keys (ru, en) in ${new Set(Object.keys(en).map((k) => k.split(".")[0])).size} namespaces`)
  console.log(failures.length ? `ru/en: ${failures.length} problem(s)` : "ru/en: complete, same keys and placeholders")
  for (const f of failures.slice(0, 50)) console.log(`  ${f}`)
  const pad = (s, w) => String(s).padEnd(w)
  console.log(`\n${pad("locale", 7)}${pad("ready", 9)}${pad("done", 14)}${pad("missing", 9)}${pad("extra", 7)}${pad("placeh.", 9)}${pad("plural", 8)}${pad("=en", 7)}platform`)
  for (const r of reports) {
    const pct = ((r.translated / r.total) * 100).toFixed(1)
    console.log(`${pad(r.locale, 7)}${pad(app.LOCALE_META[r.locale].released ? "yes" : "no", 9)}${pad(`${r.translated} ${pct}%`, 14)}${pad(r.missing.length, 9)}${pad(r.extra.length, 7)}${pad(r.placeholders.length, 9)}${pad(r.plurals.length, 8)}${pad(r.untranslated.length, 7)}${r.platform.length}`)
    if (flag("keys")) for (const [what, list] of [["extra", r.extra], ["placeholders", r.placeholders], ["plurals", r.plurals]]) for (const k of list.slice(0, 40)) console.log(`    ${what}: ${k}`)
  }
  if (unused) console.log(`\nunused source keys: ${unused.length}${flag("keys") ? "\n" + unused.map((k) => `  ${k}`).join("\n") : " (--keys lists them)"}`)
}

const strictErrors = flag("strict") ? reports.reduce((n, r) => n + r.placeholders.length + r.plurals.length + r.extra.length, 0) : 0
process.exit(failures.length || strictErrors ? 1 : 0)
