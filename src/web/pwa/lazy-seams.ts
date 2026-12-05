/**
 * Web-only code splitting without touching src/renderer. The heavy editor (Monaco) and the terminal (xterm) are reached
 * from the renderer through plain static imports, so they land in the first-load chunk. This Vite plugin answers those
 * imports, for ONE named importer each, with the lazy wrappers in ./lazy/. The wrappers import the real module
 * dynamically, so Monaco and xterm become their own chunks that load when a file or a terminal is opened.
 * Electron builds never see this plugin: the desktop bundle is unchanged.
 */
import { resolve } from "node:path"
import type { Plugin } from "vite"

export interface LazySeam {
  /** Path of the importing renderer file, relative to the repo root. */
  importer: string
  /** Path of the real module being imported, relative to the repo root, without extension. */
  target: string
  /** Replacement module in src/web/pwa/lazy, relative to the repo root. */
  replacement: string
}

export const LAZY_SEAMS: LazySeam[] = [
  {
    importer: "src/renderer/features/dock/tabs/files-tab.tsx",
    target: "src/renderer/features/file-viewer/components/file-viewer-body",
    replacement: "src/web/pwa/lazy/file-viewer-body.tsx",
  },
  {
    importer: "src/renderer/features/terminal/terminal-body.tsx",
    target: "src/renderer/features/terminal/terminal",
    replacement: "src/web/pwa/lazy/terminal.tsx",
  },
  {
    importer: "src/renderer/features/terminal/terminal-body.tsx",
    target: "src/renderer/features/terminal/helpers",
    replacement: "src/web/pwa/lazy/terminal-helpers.ts",
  },
]

const strip = (id: string): string => id.split("?")[0]!.replace(/\\/g, "/")

export function lazySeams(root: string, seams: LazySeam[] = LAZY_SEAMS): Plugin {
  const abs = (path: string): string => resolve(root, path).replace(/\\/g, "/")
  return {
    name: "gora-web-lazy-seams",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer || !source.startsWith(".")) return null
      const from = strip(importer)
      const candidates = seams.filter((seam) => abs(seam.importer) === from)
      if (candidates.length === 0) return null
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (!resolved) return null
      const target = strip(resolved.id)
      const hit = candidates.find((seam) => /\.(tsx?|jsx?)$/.test(target) && target.slice(0, target.lastIndexOf(".")) === abs(seam.target))
      return hit ? abs(hit.replacement) : null
    },
  }
}
