/**
 * Repo layout: which folders of a project are git checkouts, and which of them are only COPIES of another checkout.
 * A linked worktree (`git worktree add`) and a second clone of the same repository hold the same backend again; reading
 * them as services of their own multiplies every count and breaks the plan matching. This module finds them from the
 * files git itself leaves (a `.git` FILE that points into `<repo>/.git/worktrees/<name>`, a `.git` folder with the same
 * `origin`), so it needs no git process, works on any folder names and is testable with a fake file system.
 */
import { posix } from "node:path"
import type { DetectFs } from "./units"

export type CheckoutKind = "primary" | "worktree" | "submodule" | "clone"

export interface Checkout {
  /** Folder relative to the project root; "" is the root itself. */
  dir: string
  kind: CheckoutKind
  /** The remote the checkout was cloned from, when its config names one. */
  origin: string | null
  /** For a linked worktree: the folder of the checkout it belongs to, as git wrote it (absolute or relative). */
  gitdir: string | null
}

/** Folders a checkout never hides in. */
const SKIP = new Set([
  "node_modules", "dist", "build", "out", "target", "vendor", ".git", ".venv", "venv", "env", "__pycache__", ".next", ".turbo", "coverage",
  ".cache", ".tox", "site-packages", ".gradle", ".nuxt", ".svelte-kit",
])
const MAX_DEPTH = 5
const MAX_DIRS = 3000

/** `gitdir: /x/repo/.git/worktrees/name` (a linked worktree) versus `gitdir: ../.git/modules/lib` (a submodule). */
export function parseGitFile(text: string): { gitdir: string; kind: "worktree" | "submodule" | "other" } | null {
  const m = /^\s*gitdir:\s*(.+?)\s*$/m.exec(text)
  if (!m) return null
  const gitdir = m[1]!.replace(/\\/g, "/")
  if (/\/worktrees\/[^/]+\/?$/.test(gitdir)) return { gitdir, kind: "worktree" }
  if (/\/modules\//.test(gitdir)) return { gitdir, kind: "submodule" }
  return { gitdir, kind: "other" }
}

/** The first `url =` of the `[remote "origin"]` section of a git config, normalised so ssh and https forms of one repo agree. */
export function originOfConfig(text: string): string | null {
  let inOrigin = false
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith("[")) { inOrigin = /^\[remote\s+"origin"\]$/.test(line); continue }
    if (!inOrigin) continue
    const m = /^url\s*=\s*(.+)$/.exec(line)
    if (m) return normaliseRemote(m[1]!.trim())
  }
  return null
}

export function normaliseRemote(url: string): string {
  return url
    .replace(/^git\+/, "")
    .replace(/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?/i, "")
    .replace(/^[^@/]+@/, "")
    .replace(/:(?!\d+\/)/, "/")
    .replace(/\.git\/?$/, "")
    .replace(/\/+$/, "")
    .toLowerCase()
}

/** Every git checkout under the root (depth <= 5), the root included. A linked worktree is not entered. */
export async function detectCheckouts(fs: DetectFs): Promise<Checkout[]> {
  const found: Checkout[] = []
  let visited = 0
  const visit = async (dir: string, depth: number): Promise<void> => {
    if (visited++ > MAX_DIRS) return
    const entries = await fs.listDir(dir)
    if (!entries) return
    const at = (name: string) => (dir ? `${dir}/${name}` : name)
    const git = entries.find((e) => e.name === ".git")
    if (git) {
      if (git.dir) {
        const origin = originOfConfig((await fs.readText(at(".git/config"))) ?? "")
        found.push({ dir, kind: "primary", origin, gitdir: null })
      } else {
        const parsed = parseGitFile((await fs.readText(at(".git"))) ?? "")
        if (parsed?.kind === "worktree") {
          found.push({ dir, kind: "worktree", origin: null, gitdir: parsed.gitdir })
          // a worktree holds a whole copy of its checkout: never read into it
          if (depth > 0) return
        } else if (parsed?.kind === "submodule") {
          found.push({ dir, kind: "submodule", origin: null, gitdir: parsed.gitdir })
        }
      }
    }
    if (depth >= MAX_DEPTH) return
    for (const e of [...entries].sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.dir && !SKIP.has(e.name)) await visit(at(e.name), depth + 1)
    }
  }
  await visit("", 0)
  return found
}

/**
 * The folders that only duplicate another checkout: linked worktrees, and second clones of a repository that is already
 * there (same origin; the shallowest one, then the first by name, is the real one). The root is never excluded: a project
 * that itself lives in a worktree is read as it is.
 */
export function copyDirs(checkouts: readonly Checkout[]): string[] {
  const out = new Set<string>()
  for (const c of checkouts) if (c.kind === "worktree" && c.dir !== "") out.add(c.dir)
  const byOrigin = new Map<string, Checkout[]>()
  for (const c of checkouts) {
    if (c.kind !== "primary" || !c.origin) continue
    const list = byOrigin.get(c.origin) ?? []
    list.push(c)
    byOrigin.set(c.origin, list)
  }
  for (const list of byOrigin.values()) {
    if (list.length < 2) continue
    const ordered = [...list].sort((a, b) => depthOf(a.dir) - depthOf(b.dir) || (a.dir < b.dir ? -1 : 1))
    for (const c of ordered.slice(1)) if (c.dir !== "") out.add(c.dir)
  }
  return [...out].sort()
}

const depthOf = (dir: string) => (dir === "" ? 0 : dir.split("/").length)

/** True when `rel` is `dir` or lies under it. */
export const underDir = (rel: string, dir: string) => dir !== "" && (rel === dir || rel.startsWith(`${dir}/`))

export async function detectCopyDirs(fs: DetectFs): Promise<string[]> {
  try {
    return copyDirs(await detectCheckouts(fs))
  } catch {
    return []
  }
}

/** The folder of a project root whose repository is not at the root: the one primary checkout below it, if there is exactly one that matters. */
export function primaryBelow(checkouts: readonly Checkout[]): string | null {
  const primaries = checkouts.filter((c) => c.kind === "primary")
  if (primaries.length === 0) return null
  const root = primaries.find((c) => c.dir === "")
  if (root) return ""
  const copies = new Set(copyDirs(checkouts))
  const real = primaries.filter((c) => !copies.has(c.dir))
  if (real.length === 0) return null
  // the checkout with the most linked worktrees is the home of the others; then the shallowest; then by name
  const worktreeCount = (c: Checkout) => checkouts.filter((w) => w.kind === "worktree" && (w.gitdir ?? "").replace(/\/worktrees\/[^/]+\/?$/, "").endsWith(`${posix.basename(c.dir)}/.git`)).length
  return [...real].sort((a, b) => worktreeCount(b) - worktreeCount(a) || depthOf(a.dir) - depthOf(b.dir) || (a.dir < b.dir ? -1 : 1))[0]!.dir
}
