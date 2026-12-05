/**
 * Vite plugin of the web PWA. Build only; nothing here runs in the browser.
 *   - manifest.webmanifest and the icons (copied from ./icons)
 *   - <link rel="manifest">, icons, theme-color and iOS meta tags in index.html
 *   - sw.js: ./sw.js with the shell list (critical chunks + their CSS + icons + manifest) and a version baked in
 *   - bundle-report.json: the first-load analysis that scripts/web-size-report.mjs prints and enforces
 */
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { brotliCompressSync, constants as zlib } from "node:zlib"
import type { Plugin } from "vite"
import { ICON_FILES, THEME_COLORS, buildManifest, normalizeBase } from "./manifest"
import { BOOT_MODULE_SUFFIXES, CRITICAL_BROTLI_BUDGET, analyzeBundle, budgetViolations, criticalFiles, type ChunkInfo } from "./shell"

function packageOf(id: string): string {
  const path = id.replace(/\\/g, "/")
  const match = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(path)
  if (match) return match[1]!
  if (path.includes("/src/renderer/")) return "src/renderer"
  return path.includes("/src/web/") ? "src/web" : "other"
}

export function htmlTags(base: string): string {
  const root = normalizeBase(base)
  return [
    `<link rel="manifest" href="${root}manifest.webmanifest" />`,
    `<link rel="icon" type="image/png" sizes="16x16" href="${root}icons/favicon-16.png" />`,
    `<link rel="icon" type="image/png" sizes="32x32" href="${root}icons/favicon-32.png" />`,
    `<link rel="apple-touch-icon" href="${root}icons/apple-touch-icon.png" />`,
    `<meta name="theme-color" content="${THEME_COLORS.light}" media="(prefers-color-scheme: light)" />`,
    `<meta name="theme-color" content="${THEME_COLORS.dark}" media="(prefers-color-scheme: dark)" />`,
    `<meta name="mobile-web-app-capable" content="yes" />`,
    `<meta name="apple-mobile-web-app-capable" content="yes" />`,
    `<meta name="apple-mobile-web-app-title" content="Gora" />`,
  ].join("\n    ")
}

export function webPwa(root: string, base: string): Plugin {
  const iconsDir = resolve(root, "src/web/pwa/icons")
  const swTemplate = resolve(root, "src/web/pwa/sw.js")
  return {
    name: "gora-web-pwa",
    apply: "build",
    transformIndexHtml: { order: "post", handler: (html) => html.replace("</head>", `    ${htmlTags(base)}\n  </head>`) },
    generateBundle(_options, bundle) {
      const chunks: ChunkInfo[] = []
      const raw = new Map<string, string | Uint8Array>()
      for (const item of Object.values(bundle)) {
        if (item.type !== "chunk") continue
        const packages: Record<string, number> = {}
        for (const [id, mod] of Object.entries(item.modules)) packages[packageOf(id)] = (packages[packageOf(id)] ?? 0) + mod.renderedLength
        raw.set(item.fileName, item.code)
        chunks.push({
          file: item.fileName,
          isEntry: item.isEntry,
          imports: item.imports,
          dynamicImports: item.dynamicImports,
          boot: Object.keys(item.modules).some((id) => BOOT_MODULE_SUFFIXES.some((suffix) => id.replace(/\\/g, "/").replace(/\.tsx?$/, "").endsWith(suffix.replace(/\.tsx?$/, "")))),
          css: [...(item.viteMetadata?.importedCss ?? [])],
          bytes: Buffer.byteLength(item.code),
          brotli: 0,
          packages,
        })
      }
      const critical = criticalFiles(chunks)
      for (const chunk of chunks) {
        if (!critical.has(chunk.file)) continue
        chunk.brotli = brotliCompressSync(Buffer.from(raw.get(chunk.file) as string), { params: { [zlib.BROTLI_PARAM_QUALITY]: 6 } }).length
      }
      const analysis = analyzeBundle(chunks)
      // CSS is not a chunk: add its brotli to the critical total.
      let cssBrotli = 0
      for (const file of analysis.criticalCss) {
        const asset = bundle[file]
        if (asset?.type === "asset") cssBrotli += brotliCompressSync(Buffer.from(asset.source as string), { params: { [zlib.BROTLI_PARAM_QUALITY]: 6 } }).length
      }
      const total = { ...analysis, criticalBrotli: analysis.criticalBrotli + cssBrotli }
      this.emitFile({
        type: "asset",
        fileName: "bundle-report.json",
        source: JSON.stringify({ ...total, cssBrotli, budget: CRITICAL_BROTLI_BUDGET, violations: budgetViolations(total) }, null, 1),
      })

      const manifest = buildManifest(base)
      this.emitFile({ type: "asset", fileName: "manifest.webmanifest", source: JSON.stringify(manifest, null, 2) })
      for (const icon of ICON_FILES) this.emitFile({ type: "asset", fileName: `icons/${icon}`, source: readFileSync(resolve(iconsDir, icon)) })

      const shell = [
        "./",
        "manifest.webmanifest",
        ...ICON_FILES.map((icon) => `icons/${icon}`),
        ...analysis.critical.map((chunk) => chunk.file),
        ...analysis.criticalCss,
      ]
      const hash = createHash("sha256").update(shell.join("\n")).update(readFileSync(swTemplate)).update(JSON.stringify(manifest))
      for (const icon of ICON_FILES) hash.update(icon).update(readFileSync(resolve(iconsDir, icon)))
      const version = hash.digest("hex").slice(0, 12)
      const source = readFileSync(swTemplate, "utf8")
        .replace("__GORA_SW_VERSION__", version)
        .replace("/*__GORA_SW_SHELL__*/ []", JSON.stringify(shell))
      if (source.includes("__GORA_SW_VERSION__") || !source.includes(JSON.stringify(shell))) throw new Error("sw.js placeholders were not replaced")
      this.emitFile({ type: "asset", fileName: "sw.js", source })
    },
  }
}
