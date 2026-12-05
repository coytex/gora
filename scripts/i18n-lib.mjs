/** Loads the language packs of the app (TypeScript) for the i18n scripts: bundles src/shared/i18n/catalogs.ts with esbuild. */
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { flatten } from "./i18n-check-core.mjs"

const require = createRequire(import.meta.url)

export const root = resolve(new URL("..", import.meta.url).pathname)
export const translationsDir = join(root, "src/shared/i18n/translations")
export const catalogueDir = join(root, "i18n/catalogue")

/** { locales: {LOCALES, LOCALE_META, SOURCE_LOCALES}, catalogs, NAMESPACES } straight from the TypeScript. */
export async function loadApp() {
  const esbuild = require("esbuild")
  const dir = mkdtempSync(join(tmpdir(), "gora-i18n-"))
  const out = join(dir, "bundle.mjs")
  try {
    await esbuild.build({
      stdin: {
        contents: `export * from "./src/shared/i18n/index.ts"; export { catalogs, NAMESPACES } from "./src/shared/i18n/catalogs.ts"`,
        resolveDir: root, sourcefile: "entry.ts", loader: "ts",
      },
      bundle: true, platform: "node", format: "esm", outfile: out, logLevel: "silent",
    })
    return await import(pathToFileURL(out).href)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

export function readTranslation(locale) {
  const file = join(translationsDir, `${locale}.json`)
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}
}

export async function loadFlat() {
  const app = await loadApp()
  return { app, ru: flatten(app.catalogs.ru), en: flatten(app.catalogs.en) }
}
