/**
 * Plain git on the mirror project's folder: the baseline commit, which paths the main tree changed since a commit,
 * what the main tree holds for them (hash, size, executable bit), and the manifest of a freshly copied tree.
 * No shell (execFile), no prompts, literal pathspecs.
 */
import { execFile } from "node:child_process"
import { createReadStream } from "node:fs"
import { lstat, mkdir, rm, writeFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { join } from "node:path"
import { promisify } from "node:util"
import { isInternalPath, isSecretPath, type HeadFile, type Manifest } from "../../../shared/mac-mirror"
import { sha256Hex } from "./store"

const execFileAsync = promisify(execFile)
const ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_LITERAL_PATHSPECS: "1" }
/**
 * Nothing in the copied folder may make git run a program, and nothing may change bytes: no hooks, no fsmonitor, no end-of-line
 * or filter conversion (the baseline, the blobs the apply writes and the manifest hashes are all the same bytes).
 */
const HARDEN = [
  "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-c", "protocol.allow=never",
  "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "-c", "core.attributesFile=/dev/null",
]
/** `info/attributes` outranks the folder's own `.gitattributes`: no text conversion, no filters, for every git run in this repository. */
const BYTE_EXACT_ATTRIBUTES = "* -text -eol -filter -ident -working-tree-encoding\n"
const IDENTITY = ["-c", "user.name=Gora", "-c", "user.email=gora@localhost", "-c", "commit.gpgsign=false"]
const MAX_BLOB = 9 * 1024 * 1024
const PATH_CHUNK = 200

export async function gitText(cwd: string, args: string[], maxBuffer = 64 * 1024 * 1024): Promise<string> {
  const { stdout } = await execFileAsync("git", [...HARDEN, "-C", cwd, ...args], { env: ENV, maxBuffer, timeout: 120_000 })
  return stdout
}

async function gitBuffer(cwd: string, args: string[]): Promise<Buffer> {
  const { stdout } = await execFileAsync("git", [...HARDEN, "-C", cwd, ...args], { env: ENV, maxBuffer: MAX_BLOB, timeout: 120_000, encoding: "buffer" })
  return stdout as unknown as Buffer
}

export async function headCommit(cwd: string): Promise<string | null> {
  try {
    return (await gitText(cwd, ["rev-parse", "--verify", "HEAD"])).trim() || null
  } catch {
    return null
  }
}

/**
 * A repository of its own with everything of the folder committed. A `.git` that came with the copy (an older desktop sends it)
 * is deleted unread: its hooks and config belong to the Mac, its history may hold what the copy must not have, and it is
 * never asked to do anything here. The copy starts a history of its own.
 */
export async function commitBaseline(cwd: string): Promise<string> {
  await rm(join(cwd, ".git"), { recursive: true, force: true })
  await gitText(cwd, ["init", "-q"])
  await mkdir(join(cwd, ".git", "info"), { recursive: true })
  await writeFile(join(cwd, ".git", "info", "attributes"), BYTE_EXACT_ATTRIBUTES)
  await gitText(cwd, ["add", "-A"])
  // i18n-ignore: a commit message in the copy's own repository
  await gitText(cwd, [...IDENTITY, "commit", "-q", "--allow-empty", "--no-verify", "-m", "Gora: Mac mirror baseline"])
  const commit = await headCommit(cwd)
  if (!commit) throw new Error("baseline commit failed")
  return commit
}

/** Paths that differ between `from` and the main tree's HEAD (added, changed, deleted; renames as both sides). */
export async function changedPaths(cwd: string, from: string): Promise<string[]> {
  const out = await gitText(cwd, ["diff", "--name-only", "--no-renames", "-z", from, "HEAD", "--"])
  return out.split("\0").filter(Boolean)
}

export interface HeadEntry extends HeadFile {
  path: string
}

/** What commit `rev` holds for `paths` (null: not there). Contents are read lazily by `readHeadBytes`. */
export async function headFiles(cwd: string, rev: string, paths: string[]): Promise<Map<string, HeadFile | null>> {
  const out = new Map<string, HeadFile | null>()
  for (const path of paths) out.set(path, null)
  for (let i = 0; i < paths.length; i += PATH_CHUNK) {
    const chunk = paths.slice(i, i + PATH_CHUNK)
    const listing = await gitText(cwd, ["ls-tree", "-r", "-l", "-z", rev, "--", ...chunk])
    for (const row of listing.split("\0").filter(Boolean)) {
      const tab = row.indexOf("\t")
      const [mode, type, , size] = row.slice(0, tab).split(/\s+/)
      const path = row.slice(tab + 1)
      if (type !== "blob") {
        out.set(path, { kind: "other", sha256: "", size: 0, exec: false })
        continue
      }
      const bytes = Number(size) || 0
      const kind = mode === "120000" ? "symlink" : mode === "100644" || mode === "100755" ? "file" : "other"
      if (kind !== "file" || bytes > MAX_BLOB) {
        out.set(path, { kind: kind === "file" ? "file" : kind, sha256: kind === "file" ? "too-large" : "", size: bytes, exec: mode === "100755" })
        continue
      }
      const content = await gitBuffer(cwd, ["cat-file", "blob", `${rev}:${path}`])
      out.set(path, { kind: "file", sha256: sha256Hex(content), size: content.length, exec: mode === "100755" })
    }
  }
  return out
}

export function readHeadBytes(cwd: string, rev: string, path: string): Promise<Buffer> {
  return gitBuffer(cwd, ["cat-file", "blob", `${rev}:${path}`])
}

function hashFile(abs: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256")
    createReadStream(abs).on("data", (chunk) => hash.update(chunk)).on("error", reject).on("end", () => resolve(hash.digest("hex")))
  })
}

/** The manifest of a copied tree: every regular tracked file outside `.git` (links and special files are not entries). */
export async function manifestOf(cwd: string): Promise<Manifest> {
  const listing = await gitText(cwd, ["ls-files", "-z"])
  const manifest: Manifest = {}
  for (const path of listing.split("\0").filter(Boolean)) {
    if (isInternalPath(path) || isSecretPath(path)) continue
    const abs = join(cwd, ...path.split("/"))
    const info = await lstat(abs).catch(() => null)
    if (!info?.isFile()) continue
    manifest[path] = { sha256: await hashFile(abs), mode: info.mode & 0o777, size: info.size }
  }
  return manifest
}
