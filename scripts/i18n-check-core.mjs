/**
 * The language-pack checks, as pure functions over flat catalogues ({ "ns.key": text | { one, other } }), so the
 * CLI (scripts/i18n-check.mjs) and the vitest suite share them. No TypeScript here: the catalogues arrive loaded.
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

export const isPlural = (v) => typeof v === "object" && v !== null && typeof v.other === "string"

/** Nested catalog -> flat { "a.b.c": text | plural }. */
export function flatten(catalog, prefix = "", out = {}) {
  for (const [name, value] of Object.entries(catalog ?? {})) {
    const path = prefix ? `${prefix}.${name}` : name
    if (typeof value === "string" || isPlural(value)) out[path] = value
    else if (value && typeof value === "object") flatten(value, path, out)
  }
  return out
}

const textOf = (v) => (typeof v === "string" ? v : Object.values(v).join(" "))
export const placeholdersOf = (v) => [...new Set([...textOf(v).matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort()
const isEmpty = (v) => v === undefined || v === null || v === "" || (isPlural(v) && v.other === "")

/** Plural categories a language really uses for whole numbers (ru: one few many other; en: one other). */
export function pluralCategories(tag) {
  const rules = new Intl.PluralRules(tag)
  const out = new Set()
  for (let n = 0; n <= 1000; n++) out.add(rules.select(n))
  return [...out].sort()
}

const MAC_WORDS = /\bMac\b|Finder|⌘|macOS/
const hasLetters = (s) => /\p{L}/u.test(s)

/**
 * Compares one locale with the English source (`en`) and the Russian source (`ru`).
 * Returns lists of keys; nothing throws.
 */
export function compareLocale({ locale, tag, flat, en, ru }) {
  const enKeys = Object.keys(en)
  const variantKeys = new Set(Object.keys(flat))
  const report = { locale, total: enKeys.filter((k) => !isEmpty(en[k])).length, translated: 0, missing: [], extra: [], placeholders: [], plurals: [], untranslated: [], platform: [] }
  const cats = pluralCategories(tag)
  for (const key of enKeys) {
    const value = flat[key]
    if (isEmpty(value)) { if (!isEmpty(en[key])) report.missing.push(key); continue }
    report.translated++
    const source = en[key]
    if (placeholdersOf(source).join() !== placeholdersOf(value).join()) report.placeholders.push(key)
    if (isPlural(source) !== isPlural(value)) report.plurals.push(`${key} (plural/plain mismatch)`)
    else if (isPlural(value)) {
      const miss = cats.filter((c) => c !== "other" && !value[c])
      if (miss.length) report.plurals.push(`${key} (${locale} needs ${cats.join("/")}; missing ${miss.join("/")})`)
    }
    if (typeof value === "string" && typeof source === "string" && value === source && source.length > 3 && hasLetters(source) && source !== ru[key]) report.untranslated.push(key)
    if (typeof source === "string" && MAC_WORDS.test(source) && !key.includes("@") && !variantKeys.has(`${key}@other`) && !(variantKeys.has(`${key}@linux`) && variantKeys.has(`${key}@win32`))) report.platform.push(key)
  }
  const known = new Set(enKeys)
  for (const key of Object.keys(flat)) if (!known.has(key) && !known.has(key.replace(/@(win32|linux|other)$/, "")) && !isEmpty(flat[key])) report.extra.push(key)
  return report
}

/** ru and en must carry the same keys and placeholders; the failing part of the check. */
export function compareSources(ru, en) {
  const ruKeys = new Set(Object.keys(ru))
  const enKeys = new Set(Object.keys(en))
  return {
    onlyRu: [...ruKeys].filter((k) => !enKeys.has(k)),
    onlyEn: [...enKeys].filter((k) => !ruKeys.has(k)),
    placeholders: [...ruKeys].filter((k) => enKeys.has(k) && placeholdersOf(ru[k]).join() !== placeholdersOf(en[k]).join()),
  }
}

function sourceFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules") continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) { if (!/\/i18n\/(locales|translations)$/.test(path)) sourceFiles(path, out) }
    else if (/\.(ts|tsx|mts|cjs|mjs|js)$/.test(name) && !/\.(test|spec)\./.test(name)) out.push(path)
  }
  return out
}

/** Keys no code refers to: no exact "ns.key" literal and no dynamic prefix ("ns.key." + variable). Informational. */
export function unusedKeys(keys, srcDir) {
  const exact = new Set()
  const prefixes = new Set()
  for (const file of sourceFiles(srcDir)) {
    const text = readFileSync(file, "utf8")
    for (const m of text.matchAll(/["'`]([A-Za-z][\w]*(?:\.[\w@]+)+)["'`]/g)) exact.add(m[1])
    for (const m of text.matchAll(/["'`]([A-Za-z][\w]*(?:\.[\w]+)*\.)(?:\$\{|["'`]\s*\+)/g)) prefixes.add(m[1])
    // a key built from a prefix with a template tail: `ns.group.${x}` or `ns.group.${x}.label`
    for (const m of text.matchAll(/`([A-Za-z][\w]*(?:\.[\w]+)*\.)\$\{/g)) prefixes.add(m[1])
  }
  const plain = (k) => k.replace(/@(win32|linux|other)$/, "")
  const prefixList = [...prefixes]
  return keys.filter((k) => !exact.has(plain(k)) && !prefixList.some((p) => plain(k).startsWith(p)))
}

/** The string objects of a flat catalogue in a stable order (namespaces in the given order, keys as written). */
export function sortedByNamespace(flat, namespaces) {
  const rank = new Map(namespaces.map((n, i) => [n, i]))
  const out = {}
  const keys = Object.keys(flat).sort((a, b) => (rank.get(a.split(".")[0]) ?? 999) - (rank.get(b.split(".")[0]) ?? 999))
  // `sort` is stable: inside a namespace the order of the source file stays
  for (const k of keys) out[k] = flat[k]
  return out
}
