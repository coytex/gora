/**
 * Mac side of «С этого Mac»: list what of a project folder travels to the
 * server and pack it as .tar.gz (./tar.ts). A git repository sends what git
 * would keep (`git ls-files -co --exclude-standard`, run with execFile — no
 * shell) plus its `.git` directory, so history and remotes survive; any other
 * folder sends everything except dependency and build caches. Symlinks travel
 * only with a relative target that stays inside the folder, and nothing is
 * read through a symlinked directory: a path git still lists under a folder
 * that was replaced by a symlink (`data -> /Volumes/Ext/data`) is left out.
 */
import { execFile } from "node:child_process"
import { lstat, open, readdir, readlink, realpath } from "node:fs/promises"
import { isAbsolute, join, posix, sep } from "node:path"
import { promisify } from "node:util"
import { SCANNED_CONFIG, SCANNED_MAX_BYTES, isSecretPath } from "../../../shared/mac-mirror"
import { findSecrets } from "../../../shared/secret-patterns"
import { ProjectCreateError } from "./errors"
import { writeTarGz, type TarSourceEntry, type WriteProgress } from "./tar"
import { tm } from "../i18n"

const execFileAsync = promisify(execFile)

/** Folders that are rebuilt from the project itself and never travel (non-repo folders and submodules). */
export const EXCLUDED_DIRECTORIES: ReadonlySet<string> = new Set([
  "node_modules", ".venv", "venv", "dist", "build", ".next", ".nuxt", ".svelte-kit", ".turbo", ".cache",
  ".parcel-cache", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".gradle", "DerivedData", "Pods",
  ".git", ".Trash",
])
/** Files that are Mac noise everywhere. */
const EXCLUDED_FILES: ReadonlySet<string> = new Set([".DS_Store", "Icon\r"])

export const MAX_PACKED_ENTRIES = 300_000

export interface PackPlan {
  entries: TarSourceEntry[]
  files: number
  bytes: number
  isGitRepo: boolean
  /** With `denySecrets`: secret-like files that stay on the Mac, by relative path (names only). */
  skippedSecrets: string[]
  /** Links outside the folder and special files that were left out. */
  skippedOther: number
}

export interface PlanOptions {
  /** The Mac mirror's rule: files that look like secrets never travel, even in a folder without git. */
  denySecrets?: boolean
}

/** A `.git/config` that holds a key or a URL with a password: it stays on the Mac (the repository works without it). */
const URL_CREDENTIALS = /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/i

const toPosix = (path: string) => path.split(sep).join("/")

function insideFolder(rel: string): boolean {
  const normal = posix.normalize(rel)
  return normal !== ".." && !normal.startsWith("../") && !posix.isAbsolute(normal)
}

class Planner {
  readonly entries: TarSourceEntry[] = []
  files = 0
  bytes = 0
  private readonly seen = new Set<string>()
  /** Relative directory → it is a real directory (lstat, not reached through a symlink). */
  private readonly realDirs = new Map<string, boolean>()

  readonly skippedSecrets: string[] = []
  skippedOther = 0

  constructor(private readonly root: string, private readonly denySecrets = false) {}

  private skipSecret(rel: string): void {
    if (!this.skippedSecrets.includes(rel)) this.skippedSecrets.push(rel)
  }

  /**
   * Content check of every text file (the first SCANNED_MAX_BYTES of it): a key-shaped string keeps it on the Mac. A file with a
   * NUL byte in its first 8 KB is binary and is not read as text. Config-like files also keep a URL with a password out.
   */
  private async holdsKey(abs: string, rel: string, size: number): Promise<boolean> {
    try {
      const handle = await open(abs, "r")
      try {
        const buffer = Buffer.alloc(Math.min(size, SCANNED_MAX_BYTES))
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
        const head = buffer.subarray(0, bytesRead)
        if (head.subarray(0, 8192).includes(0)) return false
        const text = head.toString("utf8")
        return findSecrets(text).length > 0 || (SCANNED_CONFIG.test(rel) && URL_CREDENTIALS.test(text))
      } finally {
        await handle.close()
      }
    } catch {
      return false
    }
  }

  private add(entry: TarSourceEntry) {
    if (this.seen.has(entry.path)) return
    this.seen.add(entry.path)
    if (this.entries.length >= MAX_PACKED_ENTRIES) throw new ProjectCreateError("BAD_REQUEST", tm("srvFiles.pack.tooManyFiles"))
    this.entries.push(entry)
    if (entry.kind === "file") {
      this.files += 1
      this.bytes += entry.size ?? 0
    }
  }

  /** Every parent directory of `rel`, from the top down, is a real directory and not a symlink. */
  private async parentsAreReal(rel: string): Promise<boolean> {
    const parts = rel.split("/")
    parts.pop()
    let dir = ""
    for (const part of parts) {
      dir = dir ? `${dir}/${part}` : part
      let real = this.realDirs.get(dir)
      if (real === undefined) {
        try {
          real = (await lstat(join(this.root, ...dir.split("/")))).isDirectory()
        } catch {
          real = false
        }
        this.realDirs.set(dir, real)
      }
      if (!real) return false
    }
    return true
  }

  /** One path relative to the root (posix). Directories are walked when `walk` is set. */
  async addPath(rel: string, walk: boolean): Promise<void> {
    if (!rel || !insideFolder(rel)) return
    if (!(await this.parentsAreReal(rel))) return // under a symlinked directory: its files live elsewhere
    const name = rel.split("/").pop()!
    if (EXCLUDED_FILES.has(name)) return
    // Names inside `.git` are the repository's own (a branch called «secrets-fix» is a ref, not a secret)
    if (this.denySecrets && (rel === ".git" || rel.startsWith(".git/"))) return
    if (this.denySecrets && isSecretPath(rel)) {
      this.skipSecret(rel)
      return
    }
    const abs = join(this.root, ...rel.split("/"))
    let info
    try {
      info = await lstat(abs)
    } catch {
      return // listed by git but deleted on disk
    }
    if (info.isSymbolicLink()) {
      const target = await readlink(abs).catch(() => null)
      if (!target || isAbsolute(target) || !insideFolder(posix.join(posix.dirname(rel), toPosix(target)))) {
        this.skippedOther += 1
        return
      }
      this.add({ path: rel, kind: "symlink", target: toPosix(target), mtimeMs: info.mtimeMs })
    } else if (info.isFile()) {
      if (this.denySecrets && (await this.holdsKey(abs, rel, info.size))) {
        this.skipSecret(rel)
        return
      }
      this.add({ path: rel, kind: "file", abs, size: info.size, mode: info.mode, mtimeMs: info.mtimeMs })
    } else if (info.isDirectory() && walk) {
      await this.walk(rel, false)
    } else if (!info.isDirectory()) {
      this.skippedOther += 1
    }
  }

  /** Every entry under `rel` (empty dirs included); `keepAll` also keeps names on the exclusion list (`.git` internals). */
  async walk(rel: string, keepAll: boolean): Promise<void> {
    const abs = rel ? join(this.root, ...rel.split("/")) : this.root
    if (rel) {
      const info = await lstat(abs)
      this.add({ path: rel, kind: "dir", mtimeMs: info.mtimeMs })
    }
    const children = await readdir(abs, { withFileTypes: true })
    children.sort((a, b) => a.name.localeCompare(b.name))
    for (const child of children) {
      const childRel = rel ? `${rel}/${child.name}` : child.name
      if (!keepAll && child.isDirectory() && EXCLUDED_DIRECTORIES.has(child.name)) continue
      if (this.denySecrets && !keepAll && child.isDirectory() && isSecretPath(childRel)) {
        this.skipSecret(`${childRel}/`)
        continue
      }
      if (child.isDirectory()) await this.walk(childRel, keepAll)
      else await this.addPath(childRel, false)
    }
  }
}

async function gitListing(root: string): Promise<string[] | null> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", root, "ls-files", "-co", "--exclude-standard", "-z"], {
      maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
      timeout: 120_000,
    })
    return stdout.split("\0").filter(Boolean)
  } catch {
    return null
  }
}

/** Decide what of `root` travels. */
export async function planProjectFolder(root: string, options: PlanOptions = {}): Promise<PackPlan> {
  const real = await realpath(root)
  // The mirror copies the folder the card names and no other: a root that is a link (or lies behind one) would copy whatever it
  // points to, past every check on the written path. Compared without case and accents: APFS is case-insensitive.
  if (options.denySecrets === true && real.normalize("NFC").toLowerCase() !== root.replace(/\/+$/, "").normalize("NFC").toLowerCase()) {
    throw new ProjectCreateError("BAD_REQUEST", tm("srvFiles.pack.linkedRoot"))
  }
  const info = await lstat(real)
  if (!info.isDirectory()) throw new ProjectCreateError("BAD_REQUEST", tm("srvFiles.pack.pickFolder"))
  const planner = new Planner(real, options.denySecrets === true)
  const listed = await gitListing(real)
  let isGitRepo = false
  if (listed) {
    isGitRepo = true
    for (const path of listed) await planner.addPath(path.replace(/\/+$/, ""), true) // a listed directory is a submodule: walk it
    // The mirror never sends `.git`: its hooks and config would run on the server, its history may hold what is not to be copied
    if (options.denySecrets !== true) {
      try {
        if ((await lstat(join(real, ".git"))).isDirectory()) await planner.walk(".git", true)
      } catch { /* subfolder of a repository: no .git of its own */ }
    }
  } else {
    await planner.walk("", false)
  }
  if (planner.entries.length === 0) throw new ProjectCreateError("BAD_REQUEST", tm("srvFiles.pack.noFiles"))
  return { entries: planner.entries, files: planner.files, bytes: planner.bytes, isGitRepo, skippedSecrets: planner.skippedSecrets, skippedOther: planner.skippedOther }
}

export interface PackProgress extends WriteProgress {
  totalEntries: number
  totalBytes: number
}

/** Plan and pack `root` into `outFile` (.tar.gz). */
export async function packProjectFolder(
  root: string,
  outFile: string,
  options: PlanOptions & { onProgress?: (progress: PackProgress) => void; signal?: AbortSignal } = {},
): Promise<PackPlan> {
  const plan = await planProjectFolder(root, options)
  try {
    await writeTarGz(plan.entries, outFile, {
      signal: options.signal,
      onProgress: (progress) => options.onProgress?.({ ...progress, totalEntries: plan.entries.length, totalBytes: plan.bytes }),
    })
  } catch (error) {
    if (error instanceof ProjectCreateError || (error as { name?: string }).name === "AbortError") throw error
    const code = (error as NodeJS.ErrnoException).code
    if (code === "EACCES" || code === "EPERM") throw new ProjectCreateError("FORBIDDEN", tm("srvFiles.pack.noAccess"))
    if (code === "ENOSPC") throw new ProjectCreateError("INTERNAL_SERVER_ERROR", tm("srvFiles.pack.noSpace"))
    throw new ProjectCreateError("INTERNAL_SERVER_ERROR", tm("srvFiles.pack.failed"))
  }
  return plan
}

