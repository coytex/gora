import { readdir, readFile, access } from "node:fs/promises"
import { isAbsolute, join, relative, sep } from "node:path"
import type { ExtractorFs } from "./types"
import { isPrismaFile } from "./prisma"
import { PY_SKIPPED_DIRS, isPyIgnoredRel, isPythonFile, isSqlFile } from "./walk-python"

export const IGNORED_DIRS = new Set([
  "node_modules", "dist", "build", ".git", ".gora", ".next", "coverage", ".claude", "__tests__", "__fixtures__", ".turbo",
  // conventional non-source folders: generated output, scratch space, vendored packages, caches
  "tmp", "temp", "__mocks__", "mocks", "output", "outputs", "artifacts", "out", "target", "vendor", ".output", ".nuxt", ".svelte-kit", ".vercel", ".cache", ".parcel-cache", "storybook-static",
  ...PY_SKIPPED_DIRS,
])

const MAX_LISTED = 40_000

/** The one list of source file extensions the extractor reads (a new language adapter adds its own here). */
export const SOURCE_EXTENSIONS = ["ts", "tsx", "mts", "js", "jsx", "mjs", "cjs"] as const
const SOURCE_EXT = new RegExp(`\\.(${SOURCE_EXTENSIONS.join("|")})$`)

/** Also the Python and SQL files the Python adapters read. */
const isListed = (rel: string) => isSourceFile(rel) || isPackageJson(rel) || isTsconfig(rel) || isPythonFile(rel) || isSqlFile(rel) || isPrismaFile(rel)

export const toPosix = (p: string) => p.split(sep).join("/")

/** True when any directory segment of a root-relative path is ignored. */
export function isIgnoredRel(rel: string): boolean {
  const segs = rel.split("/").filter(Boolean)
  return segs.slice(0, -1).some((s) => IGNORED_DIRS.has(s))
}

/** Plain JavaScript (TypeScript's parser reads it too). */
export const isJsFile = (name: string) => /\.(js|jsx|mjs|cjs)$/.test(name)
/** Folders that hold built or static JavaScript, never the service's own source. */
const JS_NON_SOURCE_DIRS = new Set(["public", "static", "assets", "bundles", "bundle", "min", "third_party", "generated", "dist-electron"])
/** Generated or tool-config JavaScript by its name: minified/bundled output and `*.config.js`. */
const JS_NON_SOURCE_NAME = /(\.(min|bundle|chunk|umd|esm|prod)\.[mc]?js|-min\.js|\.config\.[mc]?js|(^|\/)(\.?eslintrc|\.?prettierrc|babel\.config|jest\.setup|setupTests)\.[mc]?js)$/

export function isSourceFile(rel: string): boolean {
  const base = rel.split("/").pop() ?? rel
  if (!SOURCE_EXT.test(base) || /\.d\.(ts|mts)$/.test(base)) return false
  if (/\.(test|spec)\.(ts|tsx|mts|js|jsx|mjs|cjs)$/.test(base)) return false
  if (isJsFile(base)) {
    if (JS_NON_SOURCE_NAME.test(base)) return false
    if (rel.split("/").slice(0, -1).some((s) => JS_NON_SOURCE_DIRS.has(s))) return false
  }
  return true
}

/**
 * Minified or bundled output by what is inside: a very long line, a bundler runtime, an inline source map. Read from the text,
 * so it holds wherever the file lives (a `dist` that was not named so, a vendored copy). Plain JavaScript only.
 */
export function looksBundled(text: string): boolean {
  if (text.length < 4000) return false
  let longest = 0
  for (let from = 0; from < text.length;) {
    const to = text.indexOf("\n", from)
    const end = to < 0 ? text.length : to
    if (end - from > longest) longest = end - from
    if (longest > 1500) return true
    from = end + 1
  }
  const head = text.slice(0, 20_000)
  return /__webpack_require__|webpackChunk|webpackJsonp|parcelRequire|System\.register\(|define\.amd\b.*\bfactory\b/.test(head) && text.length > 40_000
}

export const isPackageJson = (rel: string) => rel.endsWith("/package.json") || rel === "package.json"
export const isTsconfig = (rel: string) => /(^|\/)tsconfig[^/]*\.json$/.test(rel)

export const nodeFs: ExtractorFs = {
  async listFiles(root, skipDirs, onlyDirs) {
    const out: string[] = []
    const skip = skipDirs?.length ? new Set(skipDirs.filter(Boolean)) : null
    const only = onlyDirs?.length ? onlyDirs.filter(Boolean) : null
    const inside = (rel: string) => rel === "" || !only || only.some((d) => rel === d || rel.startsWith(`${d}/`))
    const onTheWay = (rel: string) => inside(rel) || !!only?.some((d) => d.startsWith(`${rel}/`))
    const visit = async (dir: string): Promise<void> => {
      if (out.length >= MAX_LISTED) return
      let entries
      try { entries = await readdir(dir, { withFileTypes: true }) } catch { return }
      if (entries.some((e) => e.name === "pyvenv.cfg")) return // a virtualenv, whatever its name
      entries.sort((a, b) => (a.name < b.name ? -1 : 1))
      for (const e of entries) {
        if (e.isSymbolicLink()) continue
        const abs = join(dir, e.name)
        if (e.isDirectory()) {
          if (IGNORED_DIRS.has(e.name)) continue
          const relDir = toPosix(relative(root, abs))
          if (skip && skip.has(relDir)) continue
          if (!onTheWay(relDir)) continue
          await visit(abs)
        } else if (e.isFile()) {
          const rel = toPosix(relative(root, abs))
          if (isListed(rel) && inside(toPosix(relative(root, dir)))) out.push(abs)
        }
      }
    }
    await visit(root)
    return out
  },
  readFile: (abs) => readFile(abs, "utf8"),
  exists: async (abs) => { try { await access(abs); return true } catch { return false } },
}

export interface Listing {
  /** Absolute paths. */
  sources: string[]
  packages: string[]
  tsconfigs: string[]
  /** Python and SQL files (absolute), read by the Python adapters. */
  pySources: string[]
  sqlFiles: string[]
  /** Prisma schemas (absolute). */
  prismaFiles: string[]
}

/** Lists the files and applies the ignore rules to the path relative to the root. */
export async function walkRoot(root: string, fs: ExtractorFs, skipDirs?: string[], onlyDirs?: string[]): Promise<Listing> {
  const all = await fs.listFiles(root, skipDirs, onlyDirs)
  const listing: Listing = { sources: [], packages: [], tsconfigs: [], pySources: [], sqlFiles: [], prismaFiles: [] }
  const seen = new Set<string>()
  for (const entry of all) {
    const abs = isAbsolute(entry) ? entry : join(root, entry)
    if (seen.has(abs)) continue
    seen.add(abs)
    const rel = toPosix(relative(root, abs))
    if (rel.startsWith("..") || isIgnoredRel(rel)) continue
    if (isPrismaFile(rel)) { listing.prismaFiles.push(abs); continue }
    if (isPythonFile(rel) || isSqlFile(rel)) {
      if (!isPyIgnoredRel(rel)) (isSqlFile(rel) ? listing.sqlFiles : listing.pySources).push(abs)
      continue
    }
    if (isSourceFile(rel)) listing.sources.push(abs)
    else if (isPackageJson(rel) && rel.split("/").length <= 5) listing.packages.push(abs)
    else if (isTsconfig(rel)) listing.tsconfigs.push(abs)
  }
  listing.sources.sort()
  listing.pySources.sort()
  listing.sqlFiles.sort()
  listing.prismaFiles.sort()
  return listing
}
