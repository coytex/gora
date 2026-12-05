#!/usr/bin/env node
/**
 * The key catalogue translators work from.
 *
 *   node scripts/i18n-export.mjs                    write i18n/catalogue/ru.json and en.json (flat "ns.key": text)
 *   node scripts/i18n-export.mjs --check            exit 1 when the committed catalogue is out of date (report only in tests)
 *   node scripts/i18n-export.mjs --stub de [--ns chat,shell]
 *                                                   add every missing key of the namespaces to translations/de.json as ""
 *   node scripts/i18n-export.mjs --merge de part.json
 *                                                   merge translated entries into translations/de.json (known keys only,
 *                                                   placeholders must match English; bad entries are listed and skipped)
 *
 * ru.json and en.json are generated from src/shared/i18n/locales (the TypeScript stays the source of truth).
 * translations/<locale>.json is the live file the app loads: flat, plural keys hold { one, other, ... }.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs"
import { join } from "node:path"
import { isPlural, placeholdersOf, sortedByNamespace } from "./i18n-check-core.mjs"
import { catalogueDir, loadFlat, readTranslation, translationsDir } from "./i18n-lib.mjs"

const args = process.argv.slice(2)
const arg = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }
const { app, ru, en } = await loadFlat()
const json = (o) => JSON.stringify(o, null, 2) + "\n"
const namespaces = [...app.NAMESPACES]

function requireLocale(locale) {
  if (!locale || !app.LOCALES.includes(locale) || app.SOURCE_LOCALES.includes(locale)) {
    console.error(`pick a translated locale: ${app.LOCALES.filter((l) => !app.SOURCE_LOCALES.includes(l)).join(", ")}`)
    process.exit(2)
  }
}
const translationFile = (locale) => join(translationsDir, `${locale}.json`)

if (arg("stub")) {
  const locale = arg("stub")
  requireLocale(locale)
  const ns = arg("ns")?.split(",")
  const current = readTranslation(locale)
  const next = { ...current }
  for (const key of Object.keys(en)) if (!(key in next) && (!ns || ns.includes(key.split(".")[0]))) next[key] = isPlural(en[key]) ? { other: "" } : ""
  writeFileSync(translationFile(locale), json(sortedByNamespace(next, namespaces)))
  console.log(`${locale}: ${Object.keys(next).length} keys in translations/${locale}.json`)
} else if (arg("merge")) {
  const locale = arg("merge")
  requireLocale(locale)
  const part = JSON.parse(readFileSync(args[args.indexOf("--merge") + 2], "utf8"))
  const next = readTranslation(locale)
  const skipped = []
  let merged = 0
  for (const [key, value] of Object.entries(part)) {
    const source = en[key]
    const empty = value === "" || (isPlural(value) && value.other === "")
    if (source === undefined) skipped.push(`${key}: unknown key`)
    else if (empty) continue
    else if (isPlural(source) !== isPlural(value)) skipped.push(`${key}: plural/plain mismatch`)
    else if (placeholdersOf(source).join() !== placeholdersOf(value).join()) skipped.push(`${key}: placeholders ${placeholdersOf(value).join()} != ${placeholdersOf(source).join()}`)
    else { next[key] = value; merged++ }
  }
  writeFileSync(translationFile(locale), json(sortedByNamespace(next, namespaces)))
  console.log(`${locale}: merged ${merged}, skipped ${skipped.length}`)
  for (const s of skipped.slice(0, 30)) console.log(`  ${s}`)
  process.exit(skipped.length ? 1 : 0)
} else {
  const files = { "ru.json": json(sortedByNamespace(ru, namespaces)), "en.json": json(sortedByNamespace(en, namespaces)) }
  if (args.includes("--check")) {
    const stale = Object.entries(files).filter(([name, text]) => !existsSync(join(catalogueDir, name)) || readFileSync(join(catalogueDir, name), "utf8") !== text).map(([name]) => name)
    console.log(stale.length ? `out of date: ${stale.join(", ")} (run node scripts/i18n-export.mjs)` : "i18n/catalogue is up to date")
    process.exit(stale.length ? 1 : 0)
  }
  mkdirSync(catalogueDir, { recursive: true })
  for (const [name, text] of Object.entries(files)) writeFileSync(join(catalogueDir, name), text)
  console.log(`i18n/catalogue: ${Object.keys(en).length} keys in ${new Set(Object.keys(en).map((k) => k.split(".")[0])).size} namespaces`)
}
