/**
 * «Файлы» on the Mac: the transfer queue behind the upload tray and the
 * native steps of the file manager (Save As, zip downloads, «Открыть в
 * приложении», drag-out to Finder, files copied in Finder).
 *
 * Uploads (files and whole folders) run here in the main process, three at
 * a time, through the resumable upload API (`upload-client.ts`) and
 * `fileManager.importUpload`. The queue is kept in a file under userData, so
 * a reload of the window or a restart of Gora does not lose it: unfinished
 * items come back as «В очереди», and the server resumes a half-sent file by
 * its fingerprint. Downloads stream `GET /files/raw` (one file) or
 * `POST /files/zip` (folders and selections) into a `.part` file that is
 * renamed when complete.
 *
 * Mac paths never reach the server: the server sees upload ids, names and
 * the folder inside the dropped folder (`relativeDir`) only.
 *
 * Every file that arrives from the server (downloads, zips, the copies for
 * «Открыть в приложении» and drag-out) gets the `com.apple.quarantine` mark a
 * browser download gets, so Gatekeeper checks whatever runs from it, and
 * Archive Utility and DiskImageMounter pass the mark on to what they unpack.
 */
import { execFile } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { createReadStream, createWriteStream, type Stats } from "node:fs"
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, utimes, writeFile } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, extname, join, relative, resolve as resolvePath, sep } from "node:path"
import { Readable, Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import { FILE_UPLOAD_KIND, FILE_UPLOAD_OWNER } from "../../lib/assets/ids"
import { serverMutation, serverQuery } from "./common"
import type { SplitDeps } from "./types"
import { uploadFileAsset } from "./upload-client"
import { tm } from "../../lib/i18n"

export type UploadConflict = "keepBoth" | "replace" | "skip"
export type TransferState = "queued" | "preparing" | "uploading" | "publishing" | "done" | "failed" | "cancelled" | "skipped"
type ActiveState = "preparing" | "uploading" | "publishing"
const ACTIVE: ReadonlySet<TransferState> = new Set<TransferState>(["preparing", "uploading", "publishing"])
const FINISHED: ReadonlySet<TransferState> = new Set<TransferState>(["done", "failed", "cancelled", "skipped"])

/** Files in one dropped folder (more is refused with a clear message). */
export const MAX_FOLDER_FILES = 50_000
/** Upload items in the queue at once. */
export const MAX_QUEUED_ITEMS = 200_000
/** Rows sent to the window (groups count as one row). */
const MAX_SNAPSHOT_ROWS = 200

// ── Transport: the server (or the local drive on the local target) ─────────

export interface RemoteEntry { name: string; kind: "dir" | "file"; size: number; mtimeMs: number; readOnly?: boolean; link?: unknown }

/** The server's version token of a file (`fileVersion` in src/server/file-manager/core.ts). */
export const remoteVersion = (entry: { size: number; mtimeMs: number }) => `${entry.size}-${Math.round(entry.mtimeMs)}`
const codeOf = (error: unknown) => String((error as { code?: unknown } | null)?.code ?? "")
/** The file changed on the server since the version a write was based on. */
export const isConflictError = (error: unknown) => codeOf(error) === "CONFLICT"
/** The server file is not there any more (renamed, moved, trashed) or is no longer a file. */
export const isGoneError = (error: unknown) => codeOf(error) === "NOT_FOUND" || codeOf(error) === "NOT_A_FILE"
/** The server is older than this Mac's Gora and cannot replace files saved on the Mac. */
export const outdatedServer = () => tm("srvConnection.transfer.outdatedServer")
/**
 * Errors that another attempt would not change: a bad name, no rights, an
 * outdated server, an upload the server refuses (not allowed, too large, no space).
 */
export function isPermanentError(error: unknown): boolean {
  if (["BAD_REQUEST", "INVALID_NAME", "FORBIDDEN", "OUTSIDE_ROOT", "TOO_LARGE", "PAYLOAD_TOO_LARGE", "OUTDATED", "UNAUTHORIZED", "not_a_file", "too_large", "insufficient_storage"].includes(codeOf(error))) return true
  return [401, 403, 413, 507].includes(Number((error as { status?: unknown } | null)?.status))
}

export interface FilesTransport {
  /** Queue items belong to one server; another server never receives them. */
  readonly key: string
  stat(path: string, signal?: AbortSignal): Promise<RemoteEntry>
  read(path: string, signal?: AbortSignal): Promise<{ stream: Readable; size: number | null }>
  zip(paths: string[], name: string, signal?: AbortSignal): Promise<{ stream: Readable }>
  upload(
    input: { localPath: string; dir: string; name: string; relativeDir?: string; onConflict?: UploadConflict },
    options: { signal: AbortSignal; onProgress: (received: number, size: number) => void; onPrepare: (hashed: number, size: number) => void },
  ): Promise<{ name: string; skipped: boolean }>
  /**
   * Replace an existing server file's bytes with a Mac file if it still has
   * version `base` (`remoteVersion`); an error with code CONFLICT otherwise.
   * Answers the file as it is now.
   */
  uploadOver(input: { localPath: string; path: string; base: string }, options?: { signal?: AbortSignal; onProgress?: (received: number, size: number) => void }): Promise<RemoteEntry>
  /** Empty files cannot go through the upload API. */
  createEmpty(input: { dir: string; name: string; relativeDir?: string; onConflict?: UploadConflict }): Promise<{ name: string; skipped: boolean }>
  mkdirp(parent: string, path: string): Promise<void>
}

const query = (path: string) => `path=${encodeURIComponent(path)}`

/** A failed HTTP answer of `/files/*`, in the owner's words. */
export function httpFailure(status: number, what: string): Error {
  if (status === 404) return Object.assign(new Error(tm("srvConnection.transfer.http.notFound", { what })), { code: "NOT_FOUND" })
  if (status === 403) return new Error(tm("srvConnection.transfer.http.forbidden", { what }))
  if (status === 400) return new Error(tm("srvConnection.transfer.http.badRequest", { what }))
  if (status === 401) return new Error(tm("srvConnection.transfer.http.unauthorized"))
  if (status === 507) return new Error(tm("srvConnection.transfer.http.noSpace"))
  return new Error(tm("srvConnection.transfer.http.error", { status, what }))
}

function bodyStream(response: Response): Readable {
  if (!response.body) throw new Error(tm("srvConnection.transfer.http.empty"))
  return Readable.fromWeb(response.body as import("stream/web").ReadableStream)
}

export function serverFilesTransport(deps: SplitDeps, key: string): FilesTransport {
  const exists = async (path: string) => {
    try { await serverQuery(deps, "fileManager.stat", { path }); return true } catch (error) {
      // i18n-ignore: also matches the server's Russian error text
      if (/NOT_FOUND|не найден/i.test(String((error as { code?: string }).code ?? "") + String((error as Error).message ?? ""))) return false
      throw error
    }
  }
  return {
    key,
    stat: (path, signal) => serverQuery<RemoteEntry>(deps, "fileManager.stat", { path }, signal),
    async read(path, signal) {
      const response = await deps.fetchResource(`/files/raw?${query(path)}&download=1`, { method: "GET", signal })
      if (!response.ok) throw httpFailure(response.status, basename(path))
      const length = Number(response.headers.get("content-length"))
      return { stream: bodyStream(response), size: Number.isFinite(length) && length >= 0 && response.headers.has("content-length") ? length : null }
    },
    async zip(paths, name, signal) {
      const response = await deps.fetchResource("/files/zip", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ paths, name }), signal,
      })
      if (!response.ok) throw httpFailure(response.status, name)
      return { stream: bodyStream(response) }
    },
    async upload(input, options) {
      const asset = await uploadFileAsset(deps, input.localPath, { kind: FILE_UPLOAD_KIND, ownerType: FILE_UPLOAD_OWNER, ownerId: "drive", name: input.name }, options)
      const entry = await serverMutation<{ name: string; skipped?: boolean }>(deps, "fileManager.importUpload", {
        uploadId: asset.id, dir: input.dir, name: input.name, ...(input.relativeDir ? { relativeDir: input.relativeDir } : {}), ...(input.onConflict ? { onConflict: input.onConflict } : {}),
      }, options.signal)
      return { name: entry.name, skipped: entry.skipped === true }
    },
    async uploadOver(input, options = {}) {
      const name = basename(input.path)
      // An emptied file cannot go through the upload API: the server writes it empty.
      const empty = (await stat(input.localPath)).size === 0
      const asset = empty ? null : await uploadFileAsset(deps, input.localPath, { kind: FILE_UPLOAD_KIND, ownerType: FILE_UPLOAD_OWNER, ownerId: "drive", name }, options)
      let entry: RemoteEntry
      try {
        entry = await serverMutation<RemoteEntry>(deps, "fileManager.replaceUpload", { ...(asset ? { uploadId: asset.id } : {}), path: input.path, base: input.base }, options.signal)
      } catch (error) {
        // A server without the procedure (tRPC: «No procedure found on path …»).
        if (/procedure (found )?on path|no procedure/i.test(String((error as Error)?.message ?? ""))) throw Object.assign(new Error(outdatedServer()), { code: "OUTDATED" })
        throw error
      }
      if (entry?.name !== name || entry.kind !== "file") throw Object.assign(new Error(outdatedServer()), { code: "OUTDATED" })
      return { name: entry.name, kind: entry.kind, size: entry.size, mtimeMs: entry.mtimeMs }
    },
    async createEmpty(input) {
      let dir = input.dir
      if (input.relativeDir) dir = (await serverMutation<{ path: string }>(deps, "fileManager.mkdirp", { parent: input.dir, path: input.relativeDir })).path
      if (input.onConflict === "skip" || input.onConflict === "replace") {
        const target = `${dir}/${input.name}`
        if (await exists(target)) {
          if (input.onConflict === "skip") return { name: input.name, skipped: true }
          await serverMutation(deps, "fileManager.trash", { paths: [target] })
        }
      }
      const entry = await serverMutation<{ name: string }>(deps, "fileManager.createFile", { dir, name: input.name, text: "" })
      return { name: entry.name, skipped: false }
    },
    async mkdirp(parent, path) { await serverMutation(deps, "fileManager.mkdirp", { parent, path }) },
  }
}

/** The subset of the file manager the local target's transport needs. */
export interface LocalDrive {
  stat(path: string): Promise<RemoteEntry>
  openForRead(path: string): Promise<{ abs: string; size: number }>
  importFile(input: { sourcePath: string; dir: string; name: string; relativeDir?: string; onConflict?: UploadConflict; consume?: boolean }): Promise<{ name: string; skipped?: boolean }>
  replaceFile(input: { sourcePath: string; path: string; base: string; consume?: boolean }): Promise<RemoteEntry>
  mkdirp(input: { parent: string; path: string }): Promise<{ path: string }>
  createFile(input: { dir: string; name: string; text?: string }): Promise<{ name: string }>
}

/** The local target (GORA_LOCAL_FILES_ROOT): the drive is on this Mac. */
export function localFilesTransport(drive: () => LocalDrive): FilesTransport {
  return {
    key: "local",
    stat: (path) => drive().stat(path),
    async read(path) { const file = await drive().openForRead(path); return { stream: createReadStream(file.abs), size: file.size } },
    async zip() { throw new Error(tm("srvConnection.transfer.zipLocalOnly")) },
    async upload(input, options) {
      const size = (await stat(input.localPath)).size
      const temp = join(tmpdir(), `gora-upload-${process.pid}-${randomUUID()}`)
      try {
        let received = 0
        await pipeline(createReadStream(input.localPath, { signal: options.signal }), counter((n) => { received += n; options.onProgress(received, size) }), createWriteStream(temp))
        const entry = await drive().importFile({ sourcePath: temp, dir: input.dir, name: input.name, relativeDir: input.relativeDir, onConflict: input.onConflict, consume: true })
        return { name: entry.name, skipped: entry.skipped === true }
      } finally { await rm(temp, { force: true }) }
    },
    async uploadOver(input, options = {}) {
      const temp = join(tmpdir(), `gora-upload-${process.pid}-${randomUUID()}`)
      try {
        await pipeline(createReadStream(input.localPath, { signal: options.signal }), createWriteStream(temp))
        const entry = await drive().replaceFile({ sourcePath: temp, path: input.path, base: input.base, consume: true })
        return { name: entry.name, kind: entry.kind, size: entry.size, mtimeMs: entry.mtimeMs }
      } finally { await rm(temp, { force: true }) }
    },
    async createEmpty(input) {
      const dir = input.relativeDir ? (await drive().mkdirp({ parent: input.dir, path: input.relativeDir })).path : input.dir
      return { name: (await drive().createFile({ dir, name: input.name, text: "" })).name, skipped: false }
    },
    async mkdirp(parent, path) { await drive().mkdirp({ parent, path }) },
  }
}

function counter(onBytes: (n: number) => void): Transform {
  return new Transform({ transform(chunk: Buffer, _encoding, done) { onBytes(chunk.length); done(null, chunk) } })
}

// ── Local folders ─────────────────────────────────────────────────────────

/** Mac folders whose contents never leave the Mac through the file manager. */
export function isProtectedLocalPath(abs: string, home = homedir()): boolean {
  // Normalized (no `..`) and compared without case: the Mac's disk ignores case.
  const path = resolvePath(abs).toLowerCase()
  const protectedDirs = [".ssh", ".gnupg", ".aws", ".kube", join("Library", "Keychains"), join("Library", "Application Support", "gora-desktop")].map((dir) => join(home, dir).toLowerCase())
  return protectedDirs.some((dir) => path === dir || path.startsWith(dir + sep))
}

const KEEPS_KEYS = (name: string) => tm("srvConnection.transfer.keepsKeys", { name })

/**
 * A Mac path the owner picked or dropped, checked before anything is read:
 * not a symbolic link, and neither it nor where it really lives (`..`, a
 * linked parent folder) is a folder that keeps keys. Answers the real path
 * (upload from it) and its lstat.
 */
export async function checkUploadSource(localPath: string, home = homedir()): Promise<{ path: string; info: Stats }> {
  const name = basename(localPath)
  if (isProtectedLocalPath(localPath, home)) throw new Error(KEEPS_KEYS(name))
  const info = await lstat(localPath).catch((error) => {
    throw new Error((error as NodeJS.ErrnoException).code === "ENOENT" ? tm("srvConnection.transfer.local.gone", { name }) : tm("srvConnection.transfer.local.noAccess", { name }))
  })
  if (info.isSymbolicLink()) throw new Error(tm("srvConnection.transfer.local.symlink", { name }))
  const real = await realpath(localPath).catch(() => { throw new Error(tm("srvConnection.transfer.local.noAccess", { name })) })
  if (isProtectedLocalPath(real, home)) throw new Error(KEEPS_KEYS(name))
  return { path: real, info }
}

/** Finder's own files that never go to the server. */
export const isFinderJunk = (name: string) => name === ".DS_Store" || name.startsWith("._") || name === "Icon\r" || name === ".localized"

export interface LocalItem {
  localPath: string
  name: string
  kind: "file" | "dir"
  size: number
}

/** What a dropped or picked Mac path is (folders: total size and file count). */
export async function inspectLocal(localPath: string, limit = MAX_FOLDER_FILES): Promise<LocalItem & { files: number }> {
  const { path: real, info } = await checkUploadSource(localPath)
  if (info.isFile()) return { localPath, name: basename(localPath), kind: "file", size: info.size, files: 1 }
  if (!info.isDirectory()) throw new Error(tm("srvConnection.transfer.local.unsupported", { name: basename(localPath) }))
  const tree = await walkLocalFolder(real, limit, basename(localPath))
  return { localPath, name: basename(localPath), kind: "dir", size: tree.files.reduce((sum, file) => sum + file.size, 0), files: tree.files.length }
}

export interface LocalTree {
  /** `relativeDir` is the file's folder inside the dropped folder, starting with the folder's own name. */
  files: Array<{ localPath: string; name: string; relativeDir: string; size: number }>
  /** Folders with nothing to upload inside (they are created as they are). */
  emptyDirs: string[]
}

/** Every file of a Mac folder (no symbolic links, no Finder metadata), at most `limit`. */
export async function walkLocalFolder(root: string, limit = MAX_FOLDER_FILES, top = basename(root), home = homedir()): Promise<LocalTree> {
  const tree: LocalTree = { files: [], emptyDirs: [] }
  const walk = async (abs: string, rel: string): Promise<boolean> => {
    let entries: import("node:fs").Dirent[]
    try { entries = await readdir(abs, { withFileTypes: true }) } catch (error) {
      throw new Error(tm((error as NodeJS.ErrnoException).code === "EPERM" ? "srvConnection.transfer.local.folderNoAccessPerm" : "srvConnection.transfer.local.folderNoAccess", { name: basename(abs) }))
    }
    let any = false
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (isFinderJunk(entry.name)) continue
      const child = join(abs, entry.name)
      if (entry.isDirectory() && isProtectedLocalPath(child, home)) continue
      if (entry.isDirectory()) { if (await walk(child, `${rel}/${entry.name}`)) any = true; else tree.emptyDirs.push(`${rel}/${entry.name}`); continue }
      if (!entry.isFile()) continue
      if (tree.files.length >= limit) throw new Error(tm("srvConnection.transfer.local.tooManyFiles", { top, limit }))
      const info = await stat(child).catch(() => null)
      if (!info) continue
      tree.files.push({ localPath: child, name: entry.name, relativeDir: rel, size: info.size })
      any = true
    }
    return any
  }
  if (!(await walk(root, top))) tree.emptyDirs.push(top)
  // A folder whose only content is empty folders keeps just its leaves.
  tree.emptyDirs = tree.emptyDirs.filter((dir) => !tree.emptyDirs.some((other) => other !== dir && other.startsWith(`${dir}/`)))
  return tree
}

// ── Local file names ──────────────────────────────────────────────────────

/** `name`, `name (2)`, … that does not exist in `dir` yet. */
export async function freeLocalName(dir: string, name: string): Promise<string> {
  const ext = extname(name), stem = ext && ext !== name ? name.slice(0, -ext.length) : name
  for (let n = 1; n < 10_000; n++) {
    const candidate = n === 1 ? name : `${stem} (${n})${ext !== name ? ext : ""}`
    try { await lstat(join(dir, candidate)) } catch { return candidate }
  }
  throw new Error(tm("srvConnection.transfer.local.tooManySameName"))
}

/** A server name as a Mac file name (no slashes, no NUL, no leading dots that would hide it). */
export const macFileName = (name: string) => name.replace(/[/\0:]/g, "_").replace(/^\.+$/, "_") || tm("srvConnection.transfer.local.unnamed")

/** The name of the zip for a selection: the folder's name, or the shared parent's, or «Архив». */
export function zipNameFor(entries: Array<{ path: string; name: string; kind: "dir" | "file" }>, rootLabels: Record<string, string> = {}): string {
  if (entries.length === 1) return `${entries[0]!.kind === "dir" ? entries[0]!.name : entries[0]!.name.replace(/\.[^.]+$/, "") || entries[0]!.name}.zip`
  const parents = new Set(entries.map((entry) => entry.path.split("/").slice(0, -1).join("/")))
  if (parents.size === 1) {
    const parent = [...parents][0]!.split("/")
    const last = parent[parent.length - 1]
    if (last) return `${parent.length === 1 ? rootLabels[last] ?? last : last}.zip`
  }
  return tm("srvConnection.transfer.archiveZip")
}

// ── Finder clipboard ──────────────────────────────────────────────────────

/** Paths from macOS `NSFilenamesPboardType` (an XML plist array of strings). */
export function parseFilenamesPlist(xml: string): string[] {
  const decode = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_m, code) => String.fromCodePoint(Number(code))).replace(/&amp;/g, "&")
  return [...xml.matchAll(/<string>([\s\S]*?)<\/string>/g)].map((match) => decode(match[1]!)).filter((path) => path.startsWith("/"))
}

// ── Quarantine ────────────────────────────────────────────────────────────

/** The `com.apple.quarantine` value of a file Gora downloaded now (flags 0081: downloaded, not yet approved). */
export function quarantineValue(now = Date.now(), id: string = randomUUID()): string {
  return `0081;${Math.floor(now / 1000).toString(16)};Gora;${id.toUpperCase()}`
}

/**
 * Gives a file that came from the server the quarantine mark browsers set,
 * so Gatekeeper asks before anything in it runs (macOS only; `xattr` is run
 * with an argument list, never through a shell). Best effort: a file system
 * without extended attributes keeps the file as it is.
 */
export async function markQuarantined(path: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform !== "darwin") return
  await new Promise<void>((done) => {
    execFile("/usr/bin/xattr", ["-w", "com.apple.quarantine", quarantineValue(), path], { timeout: 5000 }, () => done())
  })
}

// ── Caches for «Открыть в приложении» and drag-out ───────────────────────

/**
 * Files that macOS would run (or that install or redirect) when opened, and
 * archives and disk images that would unpack or mount such files: a server
 * file never starts a program on the Mac with one click.
 */
const RUNNABLE = /\.(app|command|tool|terminal|sh|bash|zsh|csh|ksh|fish|py|pl|rb|php|jar|pkg|mpkg|workflow|action|scpt|scptd|applescript|osax|fileloc|webloc|inetloc|mobileconfig|prefpane|kext|plugin|saver|dylib|bundle|definition|shortcut|dmg|sparseimage|sparsebundle|iso|img|cdr|zip|xip|tar|tgz|tbz|tbz2|txz|gz|bz2|xz|zst|7z|rar|cpio|cpgz|aar)$/i
export const isRunnableName = (name: string) => RUNNABLE.test(name.trim())


export interface CachedEntry { path: string; name: string; size: number; mtimeMs: number }

/** `<cacheRoot>/<hash of the server path>/<name>`: one cached copy per server file. */
export function cachedPathFor(cacheRoot: string, entry: Pick<CachedEntry, "path" | "name">): string {
  return join(cacheRoot, createHash("sha256").update(entry.path).digest("hex").slice(0, 24), macFileName(entry.name))
}

/**
 * The copy «Открыть в приложении» makes: `<hash of server key + path>[-<version>]/<name>`.
 * A `version` gives a copy of its own, next to one that may still be open with an older version.
 */
export function openCopyPathFor(cacheRoot: string, key: string, entry: Pick<CachedEntry, "path" | "name">, version: string | null = null): string {
  const hash = (text: string) => createHash("sha256").update(text).digest("hex")
  return join(cacheRoot, `${hash(`${key}\0${entry.path}`).slice(0, 24)}${version ? `-${hash(version).slice(0, 8)}` : ""}`, macFileName(entry.name))
}

/** Next to each cached copy: the copy exactly as Gora last wrote or dated it (size, date, inode). */
export const COPY_STAMP = ".gora-stamp.json"
export interface CopyStamp { size: number; mtimeMs: number; ino: number }
const stampPath = (local: string) => join(dirname(local), COPY_STAMP)

/** Record the copy as it is now (after Gora downloaded it or gave it the server's date). Best effort. */
export async function writeCopyStamp(local: string): Promise<CopyStamp | null> {
  const info = await stat(local).catch(() => null as Stats | null)
  if (!info?.isFile()) return null
  const stamp: CopyStamp = { size: info.size, mtimeMs: info.mtimeMs, ino: info.ino }
  await writeFile(stampPath(local), JSON.stringify(stamp), { mode: 0o600 }).catch(() => {})
  return stamp
}

export async function readCopyStamp(local: string): Promise<CopyStamp | null> {
  try {
    const stamp = JSON.parse(await readFile(stampPath(local), "utf8")) as CopyStamp
    return typeof stamp?.size === "number" && typeof stamp.mtimeMs === "number" && typeof stamp.ino === "number" ? stamp : null
  } catch { return null }
}

/**
 * A cached copy changed since Gora last wrote it (its stamp): edited on the
 * Mac, so it is never downloaded over. No stamp: nothing to tell, not edited.
 */
export async function copyLooksEdited(local: string): Promise<boolean> {
  const [info, stamp] = await Promise.all([stat(local).catch(() => null as Stats | null), readCopyStamp(local)])
  if (!info?.isFile() || !stamp) return false
  return info.size !== stamp.size || Math.abs(info.mtimeMs - stamp.mtimeMs) >= 1 || info.ino !== stamp.ino
}

/** True when `candidate` is inside `root` (both absolute). */
export function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return Boolean(rel) && !rel.startsWith("..") && !rel.startsWith(sep) && !/^[a-zA-Z]:/.test(rel)
}

async function isFresh(local: string, entry: CachedEntry): Promise<boolean> {
  const info = await stat(local).catch(() => null as Stats | null)
  return Boolean(info && info.isFile() && info.size === entry.size && Math.abs(info.mtimeMs - entry.mtimeMs) < 2000)
}

/** Where `~/Gora` shows a drive path, when the «Gora» disk is mounted (else null). */
export async function mountedDrivePath(path: string, home = homedir(), timeoutMs = 1500): Promise<string | null> {
  const parts = path.split("/")
  if (!parts.length || parts.some((part) => !part || part === "." || part === ".." || part.includes("\0"))) return null
  const mount = join(home, "Gora")
  const check = (async () => {
    const [disk, homeInfo] = await Promise.all([stat(mount), stat(home)])
    if (!disk.isDirectory() || disk.dev === homeInfo.dev) return null // not mounted: an ordinary folder
    const target = join(mount, ...parts)
    await stat(target)
    return target
  })().catch(() => null)
  return Promise.race([check, new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs).unref?.())])
}

// ── The queue ─────────────────────────────────────────────────────────────

interface Item {
  id: string
  target: string
  kind: "upload" | "mkdir" | "download"
  name: string
  /** upload: the Mac file; download: the destination. */
  localPath: string
  /** upload: the server folder it goes into. */
  dir: string
  relativeDir?: string
  onConflict?: UploadConflict
  /** download: server paths, and whether they come as one zip. */
  paths?: string[]
  zip?: boolean
  zipName?: string
  group?: string
  groupName?: string
  size: number
  received: number
  state: TransferState
  error?: string
  savedAs?: string
  createdAt: number
  finishedAt?: number
}

export interface TransferRow {
  /** Item id, or the group id of a folder. */
  id: string
  kind: "upload" | "download"
  name: string
  /** Server folder an upload goes into. */
  dir: string | null
  folder: boolean
  files: number
  filesDone: number
  filesFailed: number
  size: number
  received: number
  state: TransferState
  error: string | null
  savedAs: string | null
  /** Where a finished download is on this Mac. */
  localPath: string | null
}

export interface TransferSnapshot {
  rows: TransferRow[]
  totals: { items: number; finished: number; failed: number; active: number; size: number; received: number }
  /** Grows with every finished upload: the window refreshes folders when it changes. */
  completed: number
}

export interface UploadRequest {
  localPath: string
  /** Server folder. */
  dir: string
  onConflict?: UploadConflict
  /** Upload under another top-level name («Оставить оба» for a folder). */
  as?: string
}

export interface TransferQueueOptions {
  transport: () => FilesTransport | null
  /** JSON file the unfinished uploads are kept in (null: memory only). */
  storePath: string | null
  concurrency?: number
  onChange?: (snapshot: TransferSnapshot) => void
  now?: () => number
  log?: (message: string) => void
  /** Retry interval while queued items wait for a connection. */
  idleRetryMs?: number
  /** Marks a downloaded file as coming from outside (default: `markQuarantined`). */
  quarantine?: (path: string) => Promise<void>
}

const isAbort = (error: unknown, signal?: AbortSignal) =>
  Boolean(signal?.aborted) || (error instanceof Error && (error.name === "AbortError" || (error as NodeJS.ErrnoException).code === "ABORT_ERR"))
/** An error as the tray shows it (connection failures in the owner's words). */
export function transferError(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)).replace(/^TRPCClientError: /, "")
  if (/server is unreachable|fetch failed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|socket hang up|network/i.test(text)) return tm("srvConnection.transfer.err.noConnection")
  if (/not accepted by the Gora server/i.test(text)) return tm("srvConnection.transfer.err.notRecognized")
  if (/another protocol version/i.test(text)) return tm("srvConnection.transfer.err.protocol")
  if (/^(ENOENT|EACCES|EPERM)\b|no such file|permission denied/i.test(text)) return tm("srvConnection.transfer.err.macAccess")
  return text
}
const message = transferError

export function createTransferQueue(options: TransferQueueOptions) {
  const now = options.now ?? Date.now
  const concurrency = Math.max(1, options.concurrency ?? 3)
  const log = options.log ?? (() => {})
  const items = new Map<string, Item>()
  const running = new Map<string, AbortController>()
  const downloads = new Map<string, { resolve: (path: string) => void; reject: (error: Error) => void }>()
  let completed = 0
  let emitTimer: ReturnType<typeof setTimeout> | null = null
  let persistTimer: ReturnType<typeof setTimeout> | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let started = false
  let disposed = false
  const idle = new Set<() => void>()

  const persisted = (item: Item) => item.kind !== "download" && (!FINISHED.has(item.state) || item.state === "failed")

  function schedulePersist() {
    if (!options.storePath || persistTimer || disposed) return
    // A big folder's queue is a big file: write it less often.
    persistTimer = setTimeout(() => { persistTimer = null; void persist() }, items.size > 2000 ? 5000 : 500)
  }
  async function persist() {
    if (!options.storePath) return
    const rows = [...items.values()].filter(persisted).map((item) => ({ ...item, state: ACTIVE.has(item.state) ? "queued" : item.state, received: 0 }))
    const temp = `${options.storePath}.${process.pid}.tmp`
    try {
      await mkdir(dirname(options.storePath), { recursive: true })
      await writeFile(temp, JSON.stringify({ version: 1, items: rows }), { mode: 0o600 })
      await rename(temp, options.storePath)
    } catch (error) { log(`[files] could not keep the upload queue: ${message(error)}`) }
  }

  function changed(persistToo = true) {
    if (persistToo) schedulePersist()
    if (emitTimer || !options.onChange) return
    emitTimer = setTimeout(() => { emitTimer = null; options.onChange?.(snapshot()) }, 150)
  }

  function snapshot(): TransferSnapshot {
    const rows: TransferRow[] = []
    const groups = new Map<string, TransferRow & { states: Set<TransferState>; firstError: string | null }>()
    const totals = { items: 0, finished: 0, failed: 0, active: 0, size: 0, received: 0 }
    for (const item of items.values()) {
      totals.items++; totals.size += item.size
      totals.received += item.state === "done" || item.state === "skipped" ? item.size : item.received
      if (FINISHED.has(item.state)) totals.finished++
      if (item.state === "failed") totals.failed++
      if (ACTIVE.has(item.state)) totals.active++
      if (item.group) {
        let group = groups.get(item.group)
        if (!group) {
          group = { id: item.group, kind: "upload", name: item.groupName ?? item.name, dir: item.dir, folder: true, files: 0, filesDone: 0, filesFailed: 0, size: 0, received: 0, state: "queued", error: null, savedAs: null, localPath: null, states: new Set(), firstError: null }
          groups.set(item.group, group)
          rows.push(group)
        }
        if (item.kind === "upload") group.files++
        if (item.state === "done" || item.state === "skipped") group.filesDone += item.kind === "upload" ? 1 : 0
        if (item.state === "failed") { group.filesFailed++; group.firstError ??= item.error ?? null }
        group.size += item.size
        group.received += item.state === "done" || item.state === "skipped" ? item.size : item.received
        group.states.add(item.state)
        continue
      }
      rows.push({
        id: item.id, kind: item.kind === "download" ? "download" : "upload", name: item.name, dir: item.kind === "download" ? null : item.dir, folder: false,
        files: 1, filesDone: item.state === "done" ? 1 : 0, filesFailed: item.state === "failed" ? 1 : 0, size: item.size, received: item.received,
        state: item.state, error: item.error ?? null, savedAs: item.savedAs ?? null, localPath: item.kind === "download" && item.state === "done" ? item.localPath : null,
      })
    }
    for (const group of groups.values()) {
      const s = group.states
      group.state = [...ACTIVE].find((state) => s.has(state)) ?? (s.has("queued") ? "queued" : s.has("failed") ? "failed" : s.has("done") ? "done" : s.has("cancelled") ? "cancelled" : "skipped")
      group.error = group.filesFailed ? (group.filesFailed === 1 ? group.firstError : tm("srvConnection.transfer.filesFailed", { count: String(group.filesFailed) })) : null
      delete (group as Partial<typeof group>).states
      delete (group as Partial<typeof group>).firstError
    }
    // Active and waiting rows first stay visible; the oldest finished ones are dropped past the cap.
    const kept = rows.length > MAX_SNAPSHOT_ROWS
      ? [...rows.filter((row) => !FINISHED.has(row.state)).slice(0, MAX_SNAPSHOT_ROWS), ...rows.filter((row) => FINISHED.has(row.state))].slice(0, MAX_SNAPSHOT_ROWS)
      : rows
    return { rows: kept, totals, completed }
  }

  function settleIdle() {
    if ([...items.values()].some((item) => item.state === "queued" || ACTIVE.has(item.state))) return
    for (const resolve of idle) resolve()
    idle.clear()
  }

  function finish(item: Item, state: TransferState, patch: Partial<Item> = {}) {
    Object.assign(item, patch, { state, finishedAt: now() })
    if (state === "done" && item.kind === "upload") completed++
    const waiter = downloads.get(item.id)
    if (waiter) {
      downloads.delete(item.id)
      if (state === "done") waiter.resolve(item.localPath)
      else waiter.reject(new Error(state === "cancelled" ? tm("srvConnection.transfer.downloadCancelled") : item.error ?? tm("srvConnection.transfer.downloadFailed")))
    }
  }

  async function runUpload(item: Item, transport: FilesTransport, signal: AbortSignal) {
    if (item.kind === "mkdir") {
      item.state = "publishing"; changed(false)
      await transport.mkdirp(item.dir, item.relativeDir!)
      finish(item, "done")
      return
    }
    const info = await stat(item.localPath).catch(() => null)
    if (!info || !info.isFile()) throw new Error(tm("srvConnection.transfer.local.gone", { name: item.name }))
    item.size = info.size
    if (info.size === 0) {
      item.state = "publishing"; changed(false)
      const result = await transport.createEmpty({ dir: item.dir, name: item.name, relativeDir: item.relativeDir, onConflict: item.onConflict })
      finish(item, result.skipped ? "skipped" : "done", { savedAs: result.name !== item.name ? result.name : undefined })
      return
    }
    item.state = "preparing"; changed(false)
    const result = await transport.upload(
      { localPath: item.localPath, dir: item.dir, name: item.name, relativeDir: item.relativeDir, onConflict: item.onConflict },
      {
        signal,
        onPrepare: (hashed, size) => { item.size = size; item.received = 0; item.state = "preparing"; void hashed; changed(false) },
        onProgress: (received, size) => { item.size = size; item.received = received; item.state = received >= size ? "publishing" : "uploading"; changed(false) },
      },
    )
    finish(item, result.skipped ? "skipped" : "done", { received: item.size, savedAs: result.name !== item.name ? result.name : undefined })
  }

  async function runDownload(item: Item, transport: FilesTransport, signal: AbortSignal) {
    item.state = "uploading"; changed(false)
    const source = item.zip
      ? { ...(await transport.zip(item.paths!, item.zipName ?? tm("srvConnection.transfer.archiveZip"), signal)), size: null as number | null }
      : await transport.read(item.paths![0]!, signal)
    if (source.size !== null) item.size = source.size
    await mkdir(dirname(item.localPath), { recursive: true })
    const part = `${item.localPath}.part`
    try {
      // A zip is made on the fly: its size is known only at the end (size 0 meanwhile).
      await pipeline(source.stream, counter((n) => { item.received += n; changed(false) }), createWriteStream(part), { signal })
      item.size = item.received
      // Marked before it gets its name: the finished file is never there unmarked.
      await (options.quarantine ?? markQuarantined)(part)
      await rename(part, item.localPath)
    } catch (error) {
      await rm(part, { force: true }).catch(() => {})
      throw error
    }
    finish(item, "done", { received: item.size })
  }

  function pump() {
    if (disposed || !started) return
    const transport = options.transport()
    const waiting = [...items.values()].filter((item) => item.state === "queued" && item.kind !== "download" && !running.has(item.id))
    if (!waiting.length) { settleIdle(); return }
    if (!transport) {
      // Not connected yet: look again shortly instead of failing the queue.
      if (!retryTimer) retryTimer = setTimeout(() => { retryTimer = null; pump() }, options.idleRetryMs ?? 5000)
      return
    }
    let active = [...running.keys()].filter((id) => items.get(id)?.kind !== "download").length
    for (const item of waiting) {
      if (active >= concurrency) break
      if (item.target !== transport.key) continue
      active++
      start(item, transport)
    }
  }

  function start(item: Item, transport: FilesTransport) {
    const controller = new AbortController()
    running.set(item.id, controller)
    // Leaves "queued" right away, so the next pump never starts it twice.
    item.state = item.kind === "download" ? "uploading" : "preparing"
    const work = item.kind === "download" ? runDownload(item, transport, controller.signal) : runUpload(item, transport, controller.signal)
    void work
      .catch((error: unknown) => {
        if (isAbort(error, controller.signal)) finish(item, "cancelled", { received: 0 })
        else { finish(item, "failed", { error: message(error), received: 0 }); log(`[files] ${item.kind} of ${item.name} failed: ${message(error)}`) }
      })
      .finally(() => { running.delete(item.id); changed(); pump(); settleIdle() })
  }

  return {
    /** Unfinished uploads kept from the last run come back as queued. */
    async load(): Promise<number> {
      if (!options.storePath) return 0
      try {
        const stored = JSON.parse(await readFile(options.storePath, "utf8")) as { version: number; items?: Item[] }
        let restored = 0
        for (const item of stored.items ?? []) {
          if (!item || typeof item.id !== "string" || items.has(item.id) || (item.kind !== "upload" && item.kind !== "mkdir")) continue
          items.set(item.id, { ...item, state: item.state === "failed" ? "failed" : "queued", received: 0 })
          restored++
        }
        if (restored) changed(false)
        return restored
      } catch { return 0 }
    },

    /** Start working (the window asked for the queue); safe to call again. */
    start() { started = true; pump() },

    /**
     * Queue Mac files and folders for upload. A folder becomes one row of
     * the tray (its files upload one by one into the same structure).
     */
    async enqueueUploads(requests: UploadRequest[]): Promise<{ rows: string[]; files: number }> {
      const transport = options.transport()
      if (!transport) throw new Error(tm("srvConnection.transfer.queueOffline"))
      const added: Item[] = []
      const rowIds: string[] = []
      for (const request of requests) {
        const { path: real, info } = await checkUploadSource(request.localPath)
        const top = request.as?.trim() || basename(request.localPath)
        if (info.isFile()) {
          const item: Item = { id: randomUUID(), target: transport.key, kind: "upload", name: top, localPath: request.localPath, dir: request.dir, onConflict: request.onConflict, size: info.size, received: 0, state: "queued", createdAt: now() }
          added.push(item); rowIds.push(item.id)
          continue
        }
        if (!info.isDirectory()) throw new Error(tm("srvConnection.transfer.local.unsupported", { name: basename(request.localPath) }))
        // Walked where it really lives, so a folder inside that keeps keys is recognised and left out.
        const tree = await walkLocalFolder(real, MAX_FOLDER_FILES, top)
        const group = randomUUID()
        rowIds.push(group)
        for (const file of tree.files) {
          added.push({ id: randomUUID(), target: transport.key, kind: "upload", name: file.name, localPath: file.localPath, dir: request.dir, relativeDir: file.relativeDir, onConflict: request.onConflict, group, groupName: top, size: file.size, received: 0, state: "queued", createdAt: now() })
        }
        for (const dir of tree.emptyDirs) {
          added.push({ id: randomUUID(), target: transport.key, kind: "mkdir", name: dir.split("/").pop()!, localPath: request.localPath, dir: request.dir, relativeDir: dir, group, groupName: top, size: 0, received: 0, state: "queued", createdAt: now() })
        }
      }
      if (items.size + added.length > MAX_QUEUED_ITEMS) throw new Error(tm("srvConnection.transfer.queueFull"))
      // Finished rows make room for the new ones.
      for (const [id, item] of items) if (item.state === "done" || item.state === "skipped") items.delete(id)
      for (const item of added) items.set(item.id, item)
      started = true
      changed()
      pump()
      return { rows: rowIds, files: added.filter((item) => item.kind === "upload").length }
    },

    /**
     * Download server paths to `destination` (one file as itself; folders
     * and several items as one zip). Resolves with the Mac path when done.
     */
    download(spec: { paths: string[]; zip: boolean; zipName?: string; destination: string; name: string; size?: number; quiet?: boolean }): { id: string; done: Promise<string> } {
      const transport = options.transport()
      if (!transport) return { id: "", done: Promise.reject(new Error(tm("srvConnection.transfer.err.noConnection"))) }
      const item: Item = {
        id: randomUUID(), target: transport.key, kind: "download", name: spec.name, localPath: spec.destination, dir: "", paths: spec.paths, zip: spec.zip, zipName: spec.zipName,
        size: spec.size ?? 0, received: 0, state: "queued", createdAt: now(),
      }
      const done = new Promise<string>((resolve, reject) => downloads.set(item.id, { resolve, reject }))
      if (!spec.quiet) items.set(item.id, item)
      start(item, transport)
      return { id: item.id, done }
    },

    /** Cancel rows (items or folder groups); finished rows are left alone. */
    cancel(ids: string[] | "all"): number {
      let cancelled = 0
      for (const item of items.values()) {
        if (ids !== "all" && !ids.includes(item.id) && !(item.group && ids.includes(item.group))) continue
        if (FINISHED.has(item.state)) continue
        const controller = running.get(item.id)
        if (controller) controller.abort()
        else finish(item, "cancelled")
        cancelled++
      }
      changed(); settleIdle()
      return cancelled
    },

    /** Try failed or cancelled rows again. */
    retry(ids: string[]): number {
      let retried = 0
      for (const item of items.values()) {
        if (!ids.includes(item.id) && !(item.group && ids.includes(item.group))) continue
        if (item.state !== "failed" && item.state !== "cancelled") continue
        if (item.kind === "download") continue
        Object.assign(item, { state: "queued", error: undefined, received: 0, finishedAt: undefined })
        retried++
      }
      started = true
      changed(); pump()
      return retried
    },

    /** Drop finished rows from the tray (and the kept queue). */
    clear(): void {
      for (const [id, item] of items) if (FINISHED.has(item.state)) items.delete(id)
      changed()
    },

    snapshot,

    /** The Mac path of a finished download row (reveal in Finder), else null. */
    downloadedPath(id: string): string | null {
      const item = items.get(id)
      return item?.kind === "download" && item.state === "done" ? item.localPath : null
    },

    /** Resolves when nothing is queued or running (tests). */
    whenIdle(): Promise<void> {
      return new Promise((resolve) => { idle.add(resolve); settleIdle() })
    },

    async flush(): Promise<void> {
      if (persistTimer) { clearTimeout(persistTimer); persistTimer = null }
      await persist()
    },

    dispose() {
      disposed = true
      for (const controller of running.values()) controller.abort()
      for (const timer of [emitTimer, persistTimer, retryTimer]) if (timer) clearTimeout(timer)
    },
  }
}

export type TransferQueue = ReturnType<typeof createTransferQueue>

/**
 * A fresh local copy of a server file in `cacheRoot` (reused while its size
 * and date match), for «Открыть в приложении» and dragging out to Finder.
 * It is quarantined like every download (the queue marks it).
 */
export async function ensureCachedCopy(
  queue: TransferQueue,
  cacheRoot: string,
  entry: CachedEntry,
  options: { quiet?: boolean; localPath?: string } = {},
): Promise<string> {
  const local = options.localPath ?? cachedPathFor(cacheRoot, entry)
  // Two opens of one file share the download (never two writers of one `.part`).
  const running = cacheDownloads.get(local)
  if (running) { await running.catch(() => {}); return ensureCachedCopy(queue, cacheRoot, entry, options) }
  const work = (async () => {
    if (await isFresh(local, entry)) return
    const { done } = queue.download({ paths: [entry.path], zip: false, destination: local, name: entry.name, size: entry.size, quiet: options.quiet })
    await done
    const seconds = entry.mtimeMs / 1000
    await utimes(local, seconds, seconds).catch(() => {})
    await writeCopyStamp(local)
  })()
  cacheDownloads.set(local, work)
  try { await work } finally { if (cacheDownloads.get(local) === work) cacheDownloads.delete(local) }
  return local
}

const cacheDownloads = new Map<string, Promise<void>>()

/** Removes cached copies older than `maxAgeMs` (best effort); folders in `keep` stay (copies still synced). */
export async function pruneCache(cacheRoot: string, maxAgeMs: number, now = Date.now(), keep: ReadonlySet<string> = new Set()): Promise<void> {
  const dirs = await readdir(cacheRoot, { withFileTypes: true }).catch(() => [])
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue
    const abs = join(cacheRoot, dir.name)
    if (keep.has(abs)) continue
    const info = await stat(abs).catch(() => null)
    if (info && now - info.mtimeMs > maxAgeMs) await rm(abs, { recursive: true, force: true }).catch(() => {})
  }
}
