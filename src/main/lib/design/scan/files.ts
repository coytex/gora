/**
 * The scan's own file walk: breadth first (shallow files win when a budget cuts the list), no symlinks, the same ignore list as the
 * structure extractor plus what only a front end has. It lists and stats; reading is done later, under the byte and time budgets.
 */
import { createHash } from "node:crypto"
import { readdir, stat } from "node:fs/promises"
import { join } from "node:path"
import { IGNORED_DIRS, isSourceFile, isTsconfig, toPosix } from "../../structure/extract/walk"
import type { ScanBudget, ScanFile, ScanFileKind } from "./types"

/** Folders that never hold the app's own code. `.next` and friends are already in IGNORED_DIRS. */
const EXTRA_IGNORED = new Set(["public", "storybook-static"])
const MAX_LISTED = 60_000
const MAX_DEPTH = 14

const STYLE_RE = /\.(css|pcss|postcss|scss|sass|less)$/i
const CONFIG_RE = /(^|\/)tailwind\.config\.(ts|js|mjs|cjs|mts|cts)$/
const PAGE_RE = /\.(mdx?|markdown)$/i

export function kindOfPath(rel: string): ScanFileKind | null {
  const base = rel.slice(rel.lastIndexOf("/") + 1)
  if (base === "package.json") return rel.split("/").length <= 6 ? "package" : null
  if (isTsconfig(rel)) return "tsconfig"
  if (CONFIG_RE.test(rel)) return "config"
  if (STYLE_RE.test(base) && !/\.min\.css$/i.test(base)) return "style"
  if (isSourceFile(rel)) return "source"
  if (PAGE_RE.test(base)) return "page"
  return null
}

export interface Listing {
  /** Sorted by path. */
  files: ScanFile[]
  /** Files the budget left out (read candidates beyond `maxFiles`). */
  skipped: number
  /** The directory walk stopped at its cap: more files exist than were listed. */
  listCapped: boolean
  expired: boolean
}

export async function listScanFiles(
  root: string, budget: ScanBudget, expired: () => boolean, excludeDirs: readonly string[] = [],
): Promise<Listing> {
  const skipDirs = new Set(excludeDirs.map((d) => d.replace(/^\.\//, "").replace(/\/+$/, "")).filter(Boolean))
  const listed: ScanFile[] = []
  let queue: { abs: string; rel: string; depth: number }[] = [{ abs: root, rel: "", depth: 0 }]
  let listCapped = false
  let timedOut = false
  while (queue.length && !listCapped) {
    const next: typeof queue = []
    for (const dir of queue) {
      if (expired()) { timedOut = true; break }
      let entries
      try { entries = await readdir(dir.abs, { withFileTypes: true }) } catch { continue }
      if (entries.some((e) => e.name === "pyvenv.cfg")) continue
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      for (const e of entries) {
        if (e.isSymbolicLink()) continue
        const rel = dir.rel ? `${dir.rel}/${e.name}` : e.name
        if (e.isDirectory()) {
          if (IGNORED_DIRS.has(e.name) || EXTRA_IGNORED.has(e.name) || e.name.startsWith(".")) continue
          if (skipDirs.has(rel) || dir.depth + 1 > MAX_DEPTH) continue
          next.push({ abs: join(dir.abs, e.name), rel, depth: dir.depth + 1 })
        } else if (e.isFile()) {
          const kind = kindOfPath(rel)
          if (!kind) continue
          if (listed.length >= MAX_LISTED) { listCapped = true; break }
          listed.push({ path: toPosix(rel), abs: join(dir.abs, e.name), size: 0, mtimeMs: 0, kind })
        }
      }
      if (listCapped) break
    }
    if (timedOut) break
    queue = next
  }

  // choose what may be read: packages, tsconfigs and configs always; sources and styles up to maxFiles, shallowest first
  const always = listed.filter((f) => f.kind === "package" || f.kind === "tsconfig" || f.kind === "config" || f.kind === "page")
  const readable = listed.filter((f) => f.kind === "source" || f.kind === "style")
  const depthOf = (p: string) => p.split("/").length
  const ranked = readable.map((f, i) => ({ f, i })).sort((a, b) => depthOf(a.f.path) - depthOf(b.f.path) || a.i - b.i)
  const keep = new Set(ranked.slice(0, budget.maxFiles).map((r) => r.f.path))
  const skipped = Math.max(0, readable.length - budget.maxFiles)
  const chosen = [...always, ...readable.filter((f) => keep.has(f.path))].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

  for (const f of chosen) {
    try {
      const s = await stat(f.abs)
      f.size = s.size
      f.mtimeMs = Math.round(s.mtimeMs)
    } catch { /* vanished while scanning: size 0 */ }
  }
  return { files: chosen, skipped, listCapped, expired: timedOut }
}

/** Same value = same files (path, size and mtime of every listed file). */
export function fingerprintOf(files: readonly ScanFile[]): string {
  const h = createHash("sha1")
  for (const f of files) h.update(`${f.path}\u001f${f.size}\u001f${f.mtimeMs}\u001e`)
  return h.digest("hex").slice(0, 20)
}
