/**
 * The language packs stay complete and in use: Russian and English have the
 * same keys and placeholders, every key the renderer asks for exists, and
 * plurals and interpolation work in both languages.
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { catalogKeys, createTranslator, type Catalog } from "../index"
import { catalogs } from "../catalogs"

const placeholders = (catalog: Catalog, key: string) => {
  let node: unknown = catalog
  for (const part of key.split(".")) node = (node as Record<string, unknown>)[part]
  const text = typeof node === "string" ? node : Object.values(node as Record<string, string>).join(" ")
  return [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort()
}

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) sources(path, out)
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name)) out.push(path)
  }
  return out
}

describe("language packs", () => {
  it("have the same keys in Russian and English", () => {
    expect(catalogKeys(catalogs.en).sort()).toEqual(catalogKeys(catalogs.ru).sort())
  })

  it("use the same placeholders in both languages", () => {
    const mismatched = catalogKeys(catalogs.ru).filter((key) => placeholders(catalogs.ru, key).join() !== placeholders(catalogs.en, key).join())
    expect(mismatched).toEqual([])
  })

  it("contain every key the renderer uses", () => {
    const known = new Set(catalogKeys(catalogs.ru))
    const missing: string[] = []
    for (const file of sources(join(__dirname, "../../../renderer"))) {
      const text = readFileSync(file, "utf8")
      for (const match of text.matchAll(/\b(?:t|translate)\(\s*["\x27`]([A-Za-z][\w]*(?:\.[\w]+)+)["\x27`]/g)) {
        if (!known.has(match[1]!)) missing.push(`${file.split("src/")[1]}: ${match[1]}`)
      }
    }
    expect(missing).toEqual([])
  })

  it("pick plural forms and fill placeholders per language", () => {
    const tr = createTranslator({
      ru: { x: { n: { one: "{count} файл", few: "{count} файла", many: "{count} файлов", other: "{count} файла" }, hi: "Привет, {name}" } },
      en: { x: { n: { one: "{count} file", other: "{count} files" }, hi: "Hi, {name}" } },
    })
    expect(tr("ru", "x.n", { count: 1 })).toBe("1 файл")
    expect(tr("ru", "x.n", { count: 3 })).toBe("3 файла")
    expect(tr("ru", "x.n", { count: 11 })).toBe("11 файлов")
    expect(tr("en", "x.n", { count: 1 })).toBe("1 file")
    expect(tr("en", "x.n", { count: 2500 })).toBe("2,500 files")
    expect(tr("en", "x.hi", { name: "Anna" })).toBe("Hi, Anna")
  })
})
