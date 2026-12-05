/**
 * The owner's file manager over the shared file tree (`GORA_FILES_ROOT`).
 *
 * The drive is the ordinary shared roots (`library`, `workspaces`) that Samba
 * and the shared-file index already serve; a path is `<rootId>/<relative>`.
 * Every path is confined the same way the index confines it: ordinary names
 * only (`isOrdinarySharedPath`), no symlink on the way, realpath inside the
 * root. New files are staged as `.gora-write-*` next to their target and
 * published with link(2), which never replaces an existing name. Deleted
 * items move to a trash directory beside the roots (same filesystem, so a
 * delete and a restore are renames) and can be restored to where they were;
 * the trash empties itself after `trashRetentionMs` (30 days).
 *
 * Symbolic links are never followed through a path: listings may show them
 * (`links: true`) as read-only entries that name their target, and a target
 * inside a drive root is reachable through its own path (`link.path`).
 *
 * Mutations call `onMutation(changedPaths)` so the shared-file index refreshes
 * those paths (renames keep their asset/source links there by inode identity),
 * and `onRelocate(from, to)` so starred/recent marks and versions follow.
 */
import { createHash, randomUUID } from "node:crypto"
import { constants, createReadStream, type Dirent } from "node:fs"
import { chmod, cp, link, lstat, mkdir, open, readdir, readFile, readlink, realpath, rename, rm, stat, statfs, unlink, utimes, writeFile, copyFile } from "node:fs/promises"
import { basename, extname, isAbsolute, join, relative, sep } from "node:path"
import { mimeFromName } from "../../main/lib/assets/mime"
import { isOrdinarySharedPath } from "../finder/shared-files"
import { createVersionStore, type FileVersion, type VersionStore } from "./versions"
import { tm } from "../../main/lib/i18n"

export type FileManagerErrorCode =
  | "NOT_FOUND" | "EXISTS" | "INVALID_NAME" | "OUTSIDE_ROOT" | "NOT_A_DIRECTORY" | "NOT_A_FILE" | "TOO_LARGE" | "INTO_ITSELF" | "CONFLICT"

export class FileManagerError extends Error {
  constructor(readonly code: FileManagerErrorCode, message: string) { super(message); this.name = "FileManagerError" }
}

/** A drive root. `label` may be a getter so the name follows the interface language at call time. */
export interface FileManagerRoot { id: string; label: string | (() => string) }

const rootLabelOf = (root: FileManagerRoot): string => (typeof root.label === "function" ? root.label() : root.label)

export interface FileLink {
  /** The link text as stored (what `readlink` returns). */
  target: string
  /** `<rootId>/<relative>` of the target when it is inside a drive root, else null (not followed). */
  path: string | null
  /** The target does not exist. */
  broken: boolean
}

export interface FileEntry {
  name: string
  /** `<rootId>/<relative>` */
  path: string
  kind: "dir" | "file"
  size: number
  mtimeMs: number
  mime: string | null
  /** Permission bits (`mode & 0o7777`). */
  mode?: number
  /** Present on symbolic links (listed only with `links: true`); such entries are read-only. */
  link?: FileLink
  readOnly?: boolean
}

export interface FileDetails extends FileEntry {
  /** `rwxr-xr-x` */
  permissions: string
  uid: number
  gid: number
  owner: string | null
  group: string | null
  createdMs: number | null
  changedMs: number
  /** Folders: visible items directly inside. */
  itemCount: number | null
  category: FileCategory
}

export interface TrashEntry {
  id: string
  name: string
  originalPath: string
  kind: "dir" | "file"
  size: number
  deletedAt: number
  /** The folder's size is still being added up in the background. */
  sizePending?: boolean
  /** When the trash empties this item by itself. */
  expiresAt: number
}

/** The name index of the shared-file index (`shared-files-runtime.ts`). */
export interface NameCatalogHit { rootId: string; relativePath: string; kind: "file" | "dir" }
export interface NameCatalog {
  /** False until the first build finished: search walks the tree meanwhile. */
  ready(): boolean
  /** Case-insensitive substring match on the item's own name (needle of ≥ 3 characters). */
  searchNames(input: { needle: string; rootId?: string; prefix?: string; kind?: "file" | "dir"; minSize?: number; maxSize?: number; limit: number }): NameCatalogHit[]
  /** A listed directory is gone (stale entry). */
  forgetDirectory?(rootId: string, relativePath: string): void
  /** Indexed files and bytes per root. */
  totals?(): Array<{ rootId: string; files: number; bytes: number }>
}

export type ConflictMode = "error" | "replace" | "keepBoth" | "skip"

export interface FileManagerOptions {
  filesRoot: string
  roots: FileManagerRoot[]
  /** Defaults to `<filesRoot>/.gora-trash` (outside every root, same filesystem). */
  trashDir?: string
  /** Staged Finder (WebDAV) writes; defaults to `<filesRoot>/.gora-incoming` (outside every root, same filesystem). */
  incomingDir?: string
  /** Previous versions of edited files; defaults to `<filesRoot>/.gora-versions` (outside every root). */
  versionsDir?: string
  /** Items stay in the trash this long (default 30 days). */
  trashRetentionMs?: number
  /** Directory names skipped by search (dependency/toolchain caches). */
  ignoredDirectoryNames?: string[]
  /** A write happened at these `<rootId>/<relative>` paths; the shared-file index should refresh them. */
  onMutation?: (changed: string[]) => void
  /** An item moved (`to` = its new path) or left the drive (`to` = null, trashed). */
  onRelocate?: (from: string, to: string | null) => void
  /** Fast name search; without it (or before it is ready) search walks the folders. */
  catalog?: NameCatalog
  /** Absolute paths not to list right now (pre-save copies awaiting cleanup). */
  hiddenPaths?: () => ReadonlySet<string>
  /**
   * Replace an existing indexed file through the shared-file index commit path
   * (Samba-cooperating locks). "unindexed" falls back to the local atomic write.
   */
  commitExisting?: (input: { rootId: string; relativePath: string; expectedSha256: string; data: Buffer }) => Promise<"written" | "conflict" | "unindexed">
  /**
   * The same commit path for a whole file (`replaceFile`): `isBase` says the
   * file there is still the one the writer saw, `content` streams the new bytes.
   */
  commitExistingFile?: (input: { rootId: string; relativePath: string; isBase: () => Promise<boolean>; content: () => AsyncIterable<Uint8Array> }) => Promise<"written" | "conflict" | "unindexed">
}

export interface NoteContent { path: string; name: string; text: string; revision: string; mtimeMs: number; size: number }

/** Largest file the text editor opens and saves. */
export const MAX_TEXT_BYTES = 4 * 1024 * 1024
/** A Mac save of a binary file keeps the replaced bytes in the trash at most this often per file. */
export const REPLACE_KEEP_INTERVAL_MS = 30 * 60_000
/** Largest chunk one staged-write request may carry (the server's request timeout bounds a body). */
export const MAX_INCOMING_CHUNK_BYTES = 16 * 1024 * 1024
const INCOMING_ID = /^[0-9a-f]{32}$/
const INCOMING_MAX_AGE_MS = 24 * 3600_000
const TRASH_ID = /^[0-9a-f-]{36}$/
const DEFAULT_TRASH_RETENTION_MS = 30 * 24 * 3600_000
/** Version token of a file as listings report it: what a replace must still match. */
export const fileVersion = (size: number, mtimeMs: number) => `${size}-${Math.round(mtimeMs)}`
export const sha256Hex = (data: Uint8Array) => createHash("sha256").update(data).digest("hex")

export type SortKey = "name" | "mtime" | "size" | "kind"

const MAX_NAME_BYTES = 255
const absent = (error: unknown) => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")
function inside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`))
}
const clean = (path: string) => (path ?? "").replace(/^\/+|\/+$/g, "")

/** A single new name: printable, no separators, not reserved by the share. */
export function validateName(raw: string): string {
  const name = (raw ?? "").normalize("NFC").trim()
  if (!name || name === "." || name === ".." || /[\/\\\0]/.test(name) || /[\u0000-\u001f\u007f]/.test(name))
    throw new FileManagerError("INVALID_NAME", tm("srvFiles.invalidName"))
  if (Buffer.byteLength(name, "utf8") > MAX_NAME_BYTES) throw new FileManagerError("INVALID_NAME", tm("srvFiles.nameTooLong"))
  if (name.startsWith(".gora-") || !isOrdinarySharedPath(name)) throw new FileManagerError("INVALID_NAME", tm("srvFiles.nameReserved"))
  return name
}

/** A relative folder path (`a/b/c`) of valid names. */
export function validateRelativeDir(raw: string): string[] {
  const parts = (raw ?? "").replace(/\\/g, "/").split("/").map((part) => part.trim()).filter((part) => part !== "" && part !== ".")
  if (parts.length > 64) throw new FileManagerError("INVALID_NAME", tm("srvFiles.nestingTooDeep"))
  return parts.map(validateName)
}

/** A file stem from a note title: first line without markdown markers and unsafe characters. */
export function noteFileStem(title: string): string {
  const stem = title.split("\n")[0]!.replace(/^\s*(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|>\s*)/, "").replace(/[*_~`]/g, "")
    .replace(/[\/\\:\0\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "")
  const bytes = Buffer.from(stem, "utf8")
  const short = bytes.length > 120 ? bytes.subarray(0, 120).toString("utf8").replace(/�+$/, "").trim() : stem
  // The renderer recognises these names in every language (isUntitledNote) and renames the note after its first line.
  if (!short) return tm("srvFiles.notes.untitled")
  try { validateName(`${short}.md`); return short } catch { return tm("srvFiles.notes.untitled") }
}

/** `name.ext` → `name (2).ext`, `name (3).ext`, … */
export function numberedName(name: string, n: number): string {
  const ext = extname(name)
  const stem = ext && ext !== name ? name.slice(0, -ext.length) : name
  return `${stem} (${n})${ext && ext !== name ? ext : ""}`
}

/** Run `fn` over `items` with at most `limit` in flight; results keep the input order. */
export async function mapPool<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const worker = async () => { while (next < items.length) { const index = next++; results[index] = await fn(items[index]!, index) } }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker))
  return results
}

/** `rwxr-xr-x` for permission bits (setuid/setgid/sticky shown as s/S, t/T). */
export function permissionString(mode: number): string {
  const bit = (mask: number, char: string) => (mode & mask ? char : "-")
  const special = (exec: boolean, flag: boolean, on: string, off: string) => (flag ? (exec ? on : off) : exec ? "x" : "-")
  return bit(0o400, "r") + bit(0o200, "w") + special(Boolean(mode & 0o100), Boolean(mode & 0o4000), "s", "S")
    + bit(0o040, "r") + bit(0o020, "w") + special(Boolean(mode & 0o010), Boolean(mode & 0o2000), "s", "S")
    + bit(0o004, "r") + bit(0o002, "w") + special(Boolean(mode & 0o001), Boolean(mode & 0o1000), "t", "T")
}

export type FileCategory = "folder" | "image" | "video" | "audio" | "pdf" | "document" | "spreadsheet" | "presentation" | "archive" | "code" | "text" | "other"
export const FILE_CATEGORIES: readonly FileCategory[] = ["folder", "image", "video", "audio", "pdf", "document", "spreadsheet", "presentation", "archive", "code", "text", "other"]
const CATEGORY_BY_EXT: Array<[FileCategory, RegExp]> = [
  ["image", /^\.(png|jpe?g|gif|webp|heic|heif|avif|bmp|svg|ico|tiff?|raw|cr2|nef|dng)$/],
  ["video", /^\.(mp4|m4v|mov|webm|mkv|avi|wmv|flv|3gp|mts)$/],
  ["audio", /^\.(mp3|m4a|aac|wav|ogg|opus|flac|aiff?|wma)$/],
  ["pdf", /^\.pdf$/],
  ["document", /^\.(docx?|odt|rtf|pages|epub|djvu|fb2)$/],
  ["spreadsheet", /^\.(xlsx?|ods|csv|tsv|numbers)$/],
  ["presentation", /^\.(pptx?|odp|key)$/],
  ["archive", /^\.(zip|tar|gz|tgz|bz2|xz|7z|rar|zst|iso|dmg)$/],
  ["code", /^\.(js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|sql|html?|css|scss|less|vue|svelte|json|ya?ml|toml|xml|ini|conf|lua|dart|r|pl|ex|exs)$/],
  ["text", /^\.(txt|md|markdown|log|rst|org|tex)$/],
]
export function fileCategory(entry: { name: string; kind: "dir" | "file" }): FileCategory {
  if (entry.kind === "dir") return "folder"
  const ext = extname(entry.name).toLowerCase()
  for (const [category, pattern] of CATEGORY_BY_EXT) if (pattern.test(ext)) return category
  return "other"
}

/** uid/gid → name from the container's /etc/passwd and /etc/group (read once). */
let accountNames: Promise<{ users: Map<number, string>; groups: Map<number, string> }> | null = null
function accounts() {
  accountNames ??= (async () => {
    const parse = async (file: string) => {
      const map = new Map<number, string>()
      for (const line of (await readFile(file, "utf8").catch(() => "")).split("\n")) {
        const [name, , id] = line.split(":")
        if (name && id && /^\d+$/.test(id)) map.set(Number(id), name)
      }
      return map
    }
    return { users: await parse("/etc/passwd"), groups: await parse("/etc/group") }
  })()
  return accountNames
}

export interface SearchInput {
  query: string
  path?: string
  limit?: number
  kind?: "file" | "dir"
  categories?: FileCategory[]
  minSize?: number
  maxSize?: number
  modifiedAfter?: number
  modifiedBefore?: number
  showHidden?: boolean
}

export function createFileManager(options: FileManagerOptions) {
  const roots = new Map(options.roots.map((root) => [root.id, { ...root, path: join(options.filesRoot, root.id) }]))
  const trashDir = options.trashDir ?? join(options.filesRoot, ".gora-trash")
  const versionsDir = options.versionsDir ?? join(options.filesRoot, ".gora-versions")
  const trashRetentionMs = options.trashRetentionMs ?? DEFAULT_TRASH_RETENTION_MS
  const ignored = new Set(options.ignoredDirectoryNames ?? [])
  const mutated = (...changed: string[]) => { try { options.onMutation?.(changed.map(clean).filter(Boolean)) } catch { /* advisory */ } }
  const relocated = (from: string, to: string | null) => { try { options.onRelocate?.(clean(from), to === null ? null : clean(to)) } catch { /* advisory */ } }
  const versions: VersionStore = createVersionStore({ dir: versionsDir })

  const incomingDir = options.incomingDir ?? join(options.filesRoot, ".gora-incoming")
  for (const root of roots.values()) {
    if (inside(root.path, trashDir)) throw new Error("Trash must be outside the shared roots")
    if (inside(root.path, incomingDir)) throw new Error("Incoming writes must be outside the shared roots")
    if (inside(root.path, versionsDir)) throw new Error("Versions must be outside the shared roots")
  }
  let incomingPrunedAt = 0
  async function pruneIncoming(force = false) {
    if (!force && Date.now() - incomingPrunedAt <= 3600_000) return
    incomingPrunedAt = Date.now()
    // Abandoned writes (a Mac that went away mid-copy) are dropped after a day.
    for (const name of await readdir(incomingDir).catch(() => [] as string[])) {
      const abs = join(incomingDir, name)
      const info = await lstat(abs).catch(() => null)
      if (info && Date.now() - info.mtimeMs > INCOMING_MAX_AGE_MS) await rm(abs, { force: true, recursive: true }).catch(() => {})
    }
  }
  async function incomingFile(id: string): Promise<string> {
    if (!INCOMING_ID.test(id)) throw new FileManagerError("INVALID_NAME", tm("srvFiles.badUploadId"))
    await mkdir(incomingDir, { recursive: true, mode: 0o700 })
    await pruneIncoming()
    return join(incomingDir, id)
  }

  function split(path: string): { rootId: string; rel: string } {
    const [rootId = "", ...rest] = clean(path).split("/")
    if (!roots.has(rootId)) throw new FileManagerError("OUTSIDE_ROOT", tm("srvFiles.noSuchRoot"))
    return { rootId, rel: rest.join("/") }
  }

  const rootReals = new Map<string, string>()
  async function rootReal(rootId: string): Promise<string> {
    const root = roots.get(rootId)!
    let real = rootReals.get(rootId)
    if (!real) { await mkdir(root.path, { recursive: true }); real = await realpath(root.path); rootReals.set(rootId, real) }
    return real
  }

  /** Absolute path of an existing or future item, confined to its root. */
  async function resolve(path: string, { mustExist = true }: { mustExist?: boolean } = {}): Promise<{ rootId: string; rel: string; abs: string; rootPath: string }> {
    const { rootId, rel } = split(path)
    const root = roots.get(rootId)!
    await mkdir(root.path, { recursive: true })
    const rootPath = await realpath(root.path)
    if (rel && !isOrdinarySharedPath(rel)) throw new FileManagerError("OUTSIDE_ROOT", tm("srvFiles.pathUnavailable"))
    if (rel && rel.split("/").some((part) => part.startsWith(".gora-"))) throw new FileManagerError("OUTSIDE_ROOT", tm("srvFiles.pathUnavailable"))
    let current = root.path
    const parts = rel ? rel.split("/") : []
    for (let i = 0; i < parts.length; i++) {
      current = join(current, parts[i]!)
      try {
        if ((await lstat(current)).isSymbolicLink()) throw new FileManagerError("OUTSIDE_ROOT", tm("srvFiles.symlinksUnsupported"))
      } catch (error) {
        if (!absent(error)) throw error
        if (mustExist || i < parts.length - 1) throw new FileManagerError("NOT_FOUND", tm("srvFiles.notFound"))
        return { rootId, rel, abs: current, rootPath }
      }
    }
    const real = await realpath(current)
    if (!inside(rootPath, real)) throw new FileManagerError("OUTSIDE_ROOT", tm("srvFiles.pathOutside"))
    return { rootId, rel, abs: real, rootPath }
  }

  async function requireDir(path: string) {
    const target = await resolve(path)
    if (!(await stat(target.abs)).isDirectory()) throw new FileManagerError("NOT_A_DIRECTORY", tm("srvFiles.notFolder"))
    return target
  }

  const join2 = (dir: string, name: string) => (clean(dir) ? `${clean(dir)}/${name}` : name)
  const parentOf = (path: string) => clean(path).split("/").slice(0, -1).join("/")

  async function entryOf(path: string, abs: string): Promise<FileEntry | null> {
    try {
      const info = await lstat(abs)
      if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) return null
      const name = basename(abs)
      const kind = info.isDirectory() ? "dir" : "file"
      return { name, path: clean(path), kind, size: kind === "file" ? info.size : 0, mtimeMs: Math.round(info.mtimeMs), mime: kind === "file" ? mimeFromName(name) : null, mode: info.mode & 0o7777 }
    } catch (error) { if (absent(error)) return null; throw error }
  }

  /** A symbolic link as a read-only entry; its target is resolved, never walked through. */
  async function linkEntryOf(path: string, abs: string): Promise<FileEntry | null> {
    let info
    try { info = await lstat(abs) } catch (error) { if (absent(error)) return null; throw error }
    if (!info.isSymbolicLink()) return entryOf(path, abs)
    const name = basename(abs)
    const target = await readlink(abs).catch(() => "")
    let real: string | null = null
    try { real = await realpath(abs) } catch { /* broken or looping */ }
    let resolved: string | null = null, kind: "dir" | "file" = "file", size = 0, mtimeMs = info.mtimeMs
    if (real) {
      for (const root of roots.values()) {
        const base = await rootReal(root.id)
        if (!inside(base, real)) continue
        const rel = relative(base, real).split(sep).join("/")
        if (!rel || (isOrdinarySharedPath(rel) && !rel.split("/").some((part) => part.startsWith(".gora-")))) resolved = rel ? `${root.id}/${rel}` : root.id
        break
      }
      if (resolved) {
        const targetInfo = await stat(real).catch(() => null)
        if (targetInfo?.isDirectory()) kind = "dir"
        else if (targetInfo?.isFile()) size = targetInfo.size
        else resolved = null
        if (targetInfo) mtimeMs = targetInfo.mtimeMs
      }
    }
    return {
      name, path: clean(path), kind, size, mtimeMs: Math.round(mtimeMs), mime: kind === "file" ? mimeFromName(name) : null,
      mode: info.mode & 0o7777, link: { target, path: resolved, broken: real === null }, readOnly: true,
    }
  }

  const hidden = (abs: string) => options.hiddenPaths?.().has(abs) ?? false
  const visible = (name: string, showHidden: boolean) =>
    !name.startsWith(".gora-") && isOrdinarySharedPath(name) && (showHidden || !name.startsWith("."))

  function sortEntries(entries: FileEntry[], sort: SortKey = "name", direction: "asc" | "desc" = "asc"): FileEntry[] {
    const collator = new Intl.Collator("ru", { numeric: true, sensitivity: "base" })
    const sign = direction === "desc" ? -1 : 1
    return entries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1
      const delta = sort === "mtime" ? a.mtimeMs - b.mtimeMs : sort === "size" ? a.size - b.size
        : sort === "kind" ? collator.compare(extname(a.name), extname(b.name)) : 0
      return sign * (delta || collator.compare(a.name, b.name))
    })
  }

  /** A unique name in `dirAbs` for `name` (`name (2).ext`…). */
  async function freeName(dirAbs: string, name: string): Promise<string> {
    for (let n = 1; n < 10_000; n++) {
      const candidate = n === 1 ? name : numberedName(name, n)
      try { await lstat(join(dirAbs, candidate)) } catch (error) { if (absent(error)) return candidate; throw error }
    }
    throw new FileManagerError("EXISTS", tm("srvFiles.tooManySameName"))
  }

  const noLinks = async (src: string) => !(await lstat(src)).isSymbolicLink()

  async function moveOrCopy(paths: string[], to: string, mode: "move" | "copy", onConflict: ConflictMode = "error"): Promise<FileEntry[]> {
    const target = await requireDir(to)
    const results: FileEntry[] = []
    const changed: string[] = []
    if (onConflict === "error") {
      // Check every destination before touching anything, so a clash never leaves
      // half of the selection moved (the caller would then re-send what already went).
      const clashes: string[] = []
      for (const path of paths) {
        const source = await resolve(path)
        if (!source.rel) throw new FileManagerError("OUTSIDE_ROOT", tm("srvFiles.cantMoveRoot"))
        if (inside(source.abs, target.abs)) throw new FileManagerError("INTO_ITSELF", tm("srvFiles.cantMoveIntoSelf"))
        if (relative(target.abs, join(source.abs, "..")) === "") continue
        const name = basename(source.abs)
        const existing = await lstat(join(target.abs, name)).catch((error) => { if (absent(error)) return null; throw error })
        if (existing) clashes.push(name)
      }
      if (clashes.length === 1) throw new FileManagerError("EXISTS", tm("srvFiles.existsHere", { name: clashes[0] }))
      if (clashes.length > 1) throw new FileManagerError("EXISTS", (() => { const names = clashes.slice(0, 5).map((n) => `«${n}»`).join(", "); return clashes.length > 5 ? tm("srvFiles.existsManyMore", { names, count: String(clashes.length - 5) }) : tm("srvFiles.existsMany", { names }) })())
    }
    try {
      for (const path of paths) {
        const source = await resolve(path)
        if (!source.rel) throw new FileManagerError("OUTSIDE_ROOT", tm("srvFiles.cantMoveRoot"))
        if (inside(source.abs, target.abs)) throw new FileManagerError("INTO_ITSELF", tm("srvFiles.cantMoveIntoSelf"))
        const name = basename(source.abs)
        const sameDir = relative(target.abs, join(source.abs, "..")) === ""
        if (mode === "move" && sameDir) { const entry = await entryOf(path, source.abs); if (entry) results.push(entry); continue }
        let finalName = mode === "copy" && sameDir ? await freeName(target.abs, name) : name
        let dest = join(target.abs, finalName)
        const existing = await lstat(dest).catch((error) => { if (absent(error)) return null; throw error })
        if (existing) {
          if (onConflict === "skip") continue
          if (onConflict === "keepBoth") { finalName = await freeName(target.abs, name); dest = join(target.abs, finalName) }
          else if (onConflict === "replace") {
            if (inside(dest, source.abs)) throw new FileManagerError("INTO_ITSELF", tm("srvFiles.cantReplaceInside", { name: finalName }))
            await trashOne(join2(to, finalName), dest, target.rootId, join2(target.rel, finalName))
          } else throw new FileManagerError("EXISTS", tm("srvFiles.existsHere", { name: finalName }))
        }
        const destPath = join2(to, finalName)
        if (mode === "move") {
          try { await rename(source.abs, dest) } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error
            await cp(source.abs, dest, { recursive: true, errorOnExist: true, force: false, filter: noLinks })
            await rm(source.abs, { recursive: true, force: true })
          }
          changed.push(path, destPath)
          relocated(path, destPath)
          void versions.relocate(source.rootId, source.rel, target.rootId, join2(target.rel, finalName)).catch(() => {})
        } else {
          await cp(source.abs, dest, { recursive: true, errorOnExist: true, force: false, filter: noLinks })
          changed.push(destPath)
        }
        const entry = await entryOf(destPath, dest)
        if (entry) results.push(entry)
      }
    } finally { if (changed.length) mutated(...changed) }
    return results
  }

  async function sizeOf(abs: string, budget?: { deadline: number }): Promise<number> {
    if (budget && Date.now() > budget.deadline) throw new Error("budget")
    const info = await lstat(abs)
    if (!info.isDirectory()) return info.isFile() ? info.size : 0
    let total = 0
    for (const entry of await readdir(abs, { withFileTypes: true }).catch(() => [] as Dirent[])) {
      if (entry.isSymbolicLink()) continue
      total += await sizeOf(join(abs, entry.name), budget)
    }
    return total
  }

  // ---------------------------------------------------------------- trash

  /** id → entry; loaded once from the meta files, then kept up to date (the trash has one writer). */
  let trashCache: Map<string, TrashEntry> | null = null
  let trashLoadedAt = 0
  const sizeQueue: string[] = []
  let sizing = false

  async function readTrashMeta(id: string): Promise<TrashEntry | null> {
    try {
      const meta = JSON.parse(await readFile(join(trashDir, id, "meta.json"), "utf8")) as Omit<TrashEntry, "id" | "expiresAt">
      return { id, ...meta, expiresAt: meta.deletedAt + trashRetentionMs }
    } catch { return null }
  }
  async function loadTrash(): Promise<Map<string, TrashEntry>> {
    // Reloaded every 10 minutes in case something else touched the folder.
    if (trashCache && Date.now() - trashLoadedAt < 10 * 60_000) return trashCache
    let ids: string[] = []
    try { ids = await readdir(trashDir) } catch (error) { if (!absent(error)) throw error }
    const entries = await mapPool(ids.filter((id) => TRASH_ID.test(id)), 16, readTrashMeta)
    trashCache = new Map(entries.filter((e): e is TrashEntry => e !== null).map((entry) => [entry.id, entry]))
    trashLoadedAt = Date.now()
    for (const entry of trashCache.values()) if (entry.sizePending && !sizeQueue.includes(entry.id)) sizeQueue.push(entry.id)
    void drainSizes()
    return trashCache
  }
  async function writeTrashMeta(entry: TrashEntry) {
    const { id, expiresAt: _expires, ...meta } = entry
    const temp = join(trashDir, id, `meta.json.${randomUUID()}`)
    await writeFile(temp, JSON.stringify(meta))
    await rename(temp, join(trashDir, id, "meta.json"))
  }
  async function drainSizes() {
    if (sizing) return
    sizing = true
    try {
      while (sizeQueue.length) {
        const id = sizeQueue.shift()!
        const entry = trashCache?.get(id)
        if (!entry?.sizePending) continue
        const size = await sizeOf(join(trashDir, id, "item")).catch(() => null)
        if (size === null || !trashCache?.has(id)) continue
        const done: TrashEntry = { ...entry, size, sizePending: false }
        delete done.sizePending
        trashCache.set(id, done)
        await writeTrashMeta(done).catch(() => {})
      }
    } finally { sizing = false }
  }

  /**
   * Move one confined item into the trash: the move is instant, a folder's
   * size is added up afterwards. `keep` (the file with that dev/inode): a copy
   * goes into the trash and the file stays where it is with its marks (the
   * caller replaces it); any other item there is a CONFLICT, nothing moves.
   */
  async function trashOne(path: string, abs: string, rootId: string, rel: string, { keep }: { keep?: { dev: number; ino: number } } = {}): Promise<TrashEntry> {
    const info = await lstat(abs)
    if (keep && (!info.isFile() || info.dev !== keep.dev || info.ino !== keep.ino)) throw new FileManagerError("CONFLICT", tm("srvFiles.changedElsewhere"))
    await mkdir(trashDir, { recursive: true, mode: 0o770 })
    const cache = await loadTrash()
    const id = randomUUID()
    const deletedAt = Date.now()
    const entry: TrashEntry = {
      id, name: basename(abs), originalPath: `${rootId}/${rel}`, kind: info.isDirectory() ? "dir" : "file",
      size: info.isDirectory() ? 0 : info.size, deletedAt, expiresAt: deletedAt + trashRetentionMs,
      ...(info.isDirectory() ? { sizePending: true } : {}),
    }
    await mkdir(join(trashDir, id))
    await writeTrashMeta(entry)
    if (keep) {
      // A copy (a reflink where the filesystem can), never a second link: the index commits only unlinked files.
      try { await copyFile(abs, join(trashDir, id, "item"), constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE) } catch (error) {
        await rm(join(trashDir, id), { recursive: true, force: true }).catch(() => {})
        throw error
      }
      cache.set(id, entry)
      return { ...entry }
    }
    await rename(abs, join(trashDir, id, "item"))
    if (entry.kind === "dir") {
      // Small folders are summed right away (within ~150 ms); big ones in the background.
      const size = await sizeOf(join(trashDir, id, "item"), { deadline: Date.now() + 150 }).catch(() => null)
      if (size !== null) { entry.size = size; delete entry.sizePending; await writeTrashMeta(entry).catch(() => {}) }
      else sizeQueue.push(id)
    }
    cache.set(id, entry)
    relocated(path, null)
    void drainSizes()
    return { ...entry }
  }

  async function purgeIds(ids: string[]): Promise<number> {
    const cache = await loadTrash()
    let purged = 0
    for (const id of ids) {
      if (!TRASH_ID.test(id)) continue
      await rm(join(trashDir, id), { recursive: true, force: true })
      cache.delete(id)
      purged++
    }
    return purged
  }

  /** Stage bytes next to the target and publish them with link(2) under a free name. */
  async function publishNew(dirPath: string, wanted: string, fill: (stage: string) => Promise<void>): Promise<FileEntry> {
    const dir = await requireDir(dirPath)
    const name0 = validateName(wanted)
    const stage = join(dir.abs, `.gora-write-${randomUUID()}`)
    try {
      await fill(stage)
      for (let n = 1; n < 10_000; n++) {
        const name = n === 1 ? name0 : numberedName(name0, n)
        try { await link(stage, join(dir.abs, name)) } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") continue
          throw error
        }
        mutated(join2(dirPath, name))
        return (await entryOf(join2(dirPath, name), join(dir.abs, name)))!
      }
      throw new FileManagerError("EXISTS", tm("srvFiles.tooManySameName"))
    } finally { await unlink(stage).catch(() => {}) }
  }

  /**
   * Replace a file's bytes only if it still has `baseRevision`; otherwise
   * CONFLICT and nothing is written. The replacement is atomic (stage +
   * rename over the same name) and goes through the shared-file index commit
   * when indexed. The bytes it replaces are kept as a version.
   */
  async function replaceContent(path: string, data: Buffer, baseRevision: string, forceVersion = false): Promise<{ revision: string; mtimeMs: number; size: number }> {
    const target = await resolve(path)
    const info = await lstat(target.abs)
    if (!info.isFile()) throw new FileManagerError("NOT_A_FILE", tm("srvFiles.notFile"))
    if (data.length > MAX_TEXT_BYTES) throw new FileManagerError("TOO_LARGE", tm("srvFiles.fileTooBigEditor"))
    if (info.size > MAX_TEXT_BYTES) throw new FileManagerError("TOO_LARGE", tm("srvFiles.fileTooBigEditor"))
    const conflictError = () => new FileManagerError("CONFLICT", tm("srvFiles.changedElsewhere"))
    const before = await readFile(target.abs)
    if (sha256Hex(before) !== baseRevision) throw conflictError()
    if (!before.equals(data)) await versions.save(target.rootId, target.rel, before, { force: forceVersion }).catch(() => null)
    const committed = options.commitExisting
      ? await options.commitExisting({ rootId: target.rootId, relativePath: target.rel, expectedSha256: baseRevision, data })
      : "unindexed"
    if (committed === "conflict") throw conflictError()
    if (committed === "unindexed") {
      const stage = join(target.abs, "..", `.gora-write-${randomUUID()}`)
      try {
        await writeFile(stage, data, { flag: "wx", mode: info.mode & 0o777 })
        if (sha256Hex(await readFile(target.abs)) !== baseRevision) throw conflictError()
        await rename(stage, target.abs)
      } finally { await unlink(stage).catch(() => {}) }
    }
    mutated(path)
    const after = await stat(target.abs)
    return { revision: sha256Hex(data), mtimeMs: Math.round(after.mtimeMs), size: data.length }
  }

  function matchesFilters(entry: FileEntry, input: SearchInput): boolean {
    if (input.kind && entry.kind !== input.kind) return false
    if (input.categories?.length && !input.categories.includes(fileCategory(entry))) return false
    if (entry.kind === "file") {
      if (input.minSize !== undefined && entry.size < input.minSize) return false
      if (input.maxSize !== undefined && entry.size > input.maxSize) return false
    } else if (input.minSize !== undefined || input.maxSize !== undefined) return false
    if (input.modifiedAfter !== undefined && entry.mtimeMs < input.modifiedAfter) return false
    if (input.modifiedBefore !== undefined && entry.mtimeMs > input.modifiedBefore) return false
    return true
  }

  async function walkSearch(input: SearchInput, needle: string, limit: number, starts: string[]): Promise<FileEntry[]> {
    const found: FileEntry[] = []
    let visited = 0
    const queue: string[] = [...starts]
    while (queue.length && found.length < limit && visited < 100_000) {
      const dirPath = queue.shift()!
      let abs: string
      try { abs = (await resolve(dirPath)).abs } catch { continue }
      let dirents: Dirent[]
      try { dirents = await readdir(abs, { withFileTypes: true }) } catch { continue }
      for (const dirent of dirents) {
        visited++
        if (dirent.isSymbolicLink() || !visible(dirent.name, Boolean(input.showHidden)) || hidden(join(abs, dirent.name))) continue
        const childPath = join2(dirPath, dirent.name)
        if (!needle || dirent.name.toLocaleLowerCase("ru").includes(needle)) {
          const entry = await entryOf(childPath, join(abs, dirent.name))
          if (entry && matchesFilters(entry, input)) found.push(entry)
          if (found.length >= limit) break
        }
        if (dirent.isDirectory() && !ignored.has(dirent.name)) queue.push(childPath)
      }
    }
    return found
  }

  /** When a Mac save last kept a binary file's replaced bytes in the trash (per path). */
  const replaceKeptAt = new Map<string, number>()
  /** Mac saves of one file run one after another (a retry may overlap the first attempt). */
  const replacing = new Map<string, Promise<unknown>>()
  /** Free bytes where `abs` lives (null: unknown). */
  async function freeBytes(abs: string): Promise<number | null> {
    try { const info = await statfs(abs); return Number(info.bavail) * Number(info.bsize) } catch { return null }
  }
  /** Files the version list in the window handles (the text editor's files). */
  const versionable = (name: string, size: number) => size <= MAX_TEXT_BYTES && (["text", "code"].includes(fileCategory({ name, kind: "file" })) || /\.svg$/i.test(name))
  async function sha256Of(abs: string): Promise<string> {
    const hash = createHash("sha256")
    for await (const chunk of createReadStream(abs)) hash.update(chunk as Buffer)
    return hash.digest("hex")
  }

  async function replaceOnce(input: { sourcePath: string; base: string; consume?: boolean }, path: string, target: { abs: string; rootId: string; rel: string }): Promise<FileEntry> {
    const conflictError = () => new FileManagerError("CONFLICT", tm("srvFiles.changedElsewhere"))
    const info = await lstat(target.abs)
    if (!info.isFile()) throw new FileManagerError("NOT_A_FILE", tm("srvFiles.notFile"))
    const source = await stat(input.sourcePath)
    // The file already holds exactly these bytes (a retried save): done, not a conflict.
    const alreadySaved = async () => {
      const now = await lstat(target.abs).catch(() => null)
      return Boolean(now?.isFile() && now.size === source.size && await sha256Of(target.abs) === await sha256Of(input.sourcePath))
    }
    const conflictOrDone = async () => { if (await alreadySaved()) return (await entryOf(path, target.abs))!; throw conflictError() }
    if (fileVersion(info.size, info.mtimeMs) !== input.base) return conflictOrDone()
    const isBase = async () => {
      const again = await lstat(target.abs).catch(() => null)
      return Boolean(again?.isFile() && again.dev === info.dev && again.ino === info.ino && fileVersion(again.size, again.mtimeMs) === input.base)
    }
    let trashed: TrashEntry | null = null
    const name = basename(target.abs)
    try {
      if (versionable(name, info.size)) {
        const old = await readFile(target.abs)
        const same = source.size === old.length && old.equals(await readFile(input.sourcePath))
        if (!same) await versions.save(target.rootId, target.rel, old, { force: false }).catch(() => null)
      } else if (Date.now() - (replaceKeptAt.get(path) ?? 0) >= REPLACE_KEEP_INTERVAL_MS) {
        // Best effort: a full disk (or no room for a second copy) saves without the backup.
        const free = await freeBytes(target.abs)
        if (free === null || free >= 2 * info.size) {
          try { trashed = await trashOne(path, target.abs, target.rootId, target.rel, { keep: { dev: info.dev, ino: info.ino } }) } catch (error) {
            if (error instanceof FileManagerError && error.code === "CONFLICT") return conflictOrDone()
            console.warn(`[file-manager] ${path}: saved without keeping the old bytes: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }
      const committed = options.commitExistingFile
        ? await options.commitExistingFile({ rootId: target.rootId, relativePath: target.rel, isBase, content: () => createReadStream(input.sourcePath) })
        : "unindexed"
      if (committed === "conflict") return conflictOrDone()
      if (committed === "unindexed") {
        const stage = join(target.abs, "..", `.gora-write-${randomUUID()}`)
        try {
          let linked = false
          if (input.consume) {
            try { await link(input.sourcePath, stage); linked = true } catch (error) {
              if (!["EXDEV", "EPERM", "EMLINK", "ENOTSUP", "EOPNOTSUPP"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error
            }
          }
          if (!linked) await copyFile(input.sourcePath, stage, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
          await chmod(stage, info.mode & 0o777)
          // The publish time is the new version (a linked upload keeps its own mtime otherwise).
          const now = new Date()
          await utimes(stage, now, now)
          if (!(await isBase())) return conflictOrDone()
          await rename(stage, target.abs)
        } finally { await unlink(stage).catch(() => {}) }
      }
      if (trashed) replaceKeptAt.set(path, Date.now())
      trashed = null
    } finally {
      if (trashed) await purgeIds([trashed.id]).catch(() => 0)
    }
    mutated(path)
    return (await entryOf(path, target.abs))!
  }

  const api = {
    roots: () => [...roots.values()].map((root) => ({ id: root.id, label: rootLabelOf(root) })),

    /**
     * The drive path («workspaces/a/b», or a root id for a root itself) of a REAL absolute path, or null when it
     * lies outside every root or under a name the drive does not serve (`.gora-*`, `data`, `*.db`, …).
     */
    async drivePathOf(abs: string): Promise<string | null> {
      for (const root of roots.values()) {
        const base = await rootReal(root.id)
        if (!inside(base, abs)) continue
        const rel = relative(base, abs).split(sep).join("/")
        if (!rel) return root.id
        return isOrdinarySharedPath(rel) && !rel.split("/").some((part) => part.startsWith(".gora-")) ? `${root.id}/${rel}` : null
      }
      return null
    },

    /**
     * A folder's entries, sorted (folders first). `offset`/`limit` page the
     * sorted list; `total` counts every visible entry. `links` adds symbolic
     * links as read-only entries.
     */
    async list(input: { path: string; sort?: SortKey; direction?: "asc" | "desc"; showHidden?: boolean; links?: boolean; offset?: number; limit?: number }): Promise<{ path: string; entries: FileEntry[]; total: number; offset: number; hasMore: boolean }> {
      const dir = await requireDir(input.path)
      const base = clean(input.path)
      const dirents = (await readdir(dir.abs, { withFileTypes: true })).filter((dirent) =>
        (input.links || !dirent.isSymbolicLink()) && visible(dirent.name, Boolean(input.showHidden)) && !hidden(join(dir.abs, dirent.name)))
      const stated = await mapPool(dirents, 32, (dirent) => (dirent.isSymbolicLink() ? linkEntryOf : entryOf)(join2(base, dirent.name), join(dir.abs, dirent.name)))
      const all = sortEntries(stated.filter((entry): entry is FileEntry => entry !== null), input.sort, input.direction)
      const offset = Math.max(0, input.offset ?? 0)
      const entries = input.limit === undefined ? all.slice(offset) : all.slice(offset, offset + input.limit)
      return { path: base, entries, total: all.length, offset, hasMore: offset + entries.length < all.length }
    },

    /** Everything about one item (permissions, owner, dates, item count). */
    async stat(path: string): Promise<FileDetails> {
      const target = await resolve(path)
      const entry = await entryOf(clean(path), target.abs)
      if (!entry) throw new FileManagerError("NOT_FOUND", tm("srvFiles.notFound"))
      const info = await lstat(target.abs)
      const { users, groups } = await accounts()
      let itemCount: number | null = null
      if (entry.kind === "dir") {
        itemCount = (await readdir(target.abs, { withFileTypes: true }).catch(() => [] as Dirent[]))
          .filter((d) => !d.isSymbolicLink() && visible(d.name, false) && !hidden(join(target.abs, d.name))).length
      }
      const birth = info.birthtimeMs > 0 ? Math.round(info.birthtimeMs) : null
      return {
        ...entry, permissions: permissionString(info.mode & 0o7777), uid: info.uid, gid: info.gid,
        owner: users.get(info.uid) ?? null, group: groups.get(info.gid) ?? null,
        createdMs: birth, changedMs: Math.round(info.ctimeMs), itemCount, category: fileCategory(entry),
      }
    },

    async mkdir(input: { parent: string; name: string }): Promise<FileEntry> {
      const parent = await requireDir(input.parent)
      const name = validateName(input.name)
      const abs = join(parent.abs, name)
      try { await mkdir(abs) } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new FileManagerError("EXISTS", tm("srvFiles.existsHere", { name }))
        throw error
      }
      mutated(join2(input.parent, name))
      return (await entryOf(join2(input.parent, name), abs))!
    },

    /** `a/b/c` under `parent`, creating what is missing (existing folders are fine). */
    async mkdirp(input: { parent: string; path: string }): Promise<FileEntry> {
      let current = clean(input.parent)
      let abs = (await requireDir(current)).abs
      let created = false
      for (const name of validateRelativeDir(input.path)) {
        current = join2(current, name)
        const next = join(abs, name)
        const info = await lstat(next).catch((error) => { if (absent(error)) return null; throw error })
        if (info?.isSymbolicLink()) throw new FileManagerError("OUTSIDE_ROOT", tm("srvFiles.symlinksUnsupported"))
        if (info && !info.isDirectory()) throw new FileManagerError("NOT_A_DIRECTORY", tm("srvFiles.isFileNotFolder", { name }))
        if (!info) {
          try { await mkdir(next); created = true } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error }
        }
        abs = next
      }
      if (created) mutated(current)
      const entry = await entryOf(current, abs)
      if (!entry) throw new FileManagerError("NOT_FOUND", tm("srvFiles.folderNotFound"))
      return entry
    },

    async rename(input: { path: string; name: string }): Promise<FileEntry> {
      const source = await resolve(input.path)
      if (!source.rel) throw new FileManagerError("OUTSIDE_ROOT", tm("srvFiles.cantRenameRoot"))
      const name = validateName(input.name)
      const parentPath = parentOf(input.path)
      const dest = join(source.abs, "..", name)
      if (basename(source.abs) === name) return (await entryOf(join2(parentPath, name), dest))!
      // A case-only rename on a case-insensitive volume finds the source itself.
      try {
        const existing = await lstat(dest), current = await lstat(source.abs)
        if (existing.ino !== current.ino) throw new FileManagerError("EXISTS", tm("srvFiles.existsHere", { name }))
      } catch (error) { if (!absent(error)) throw error }
      await rename(source.abs, dest)
      const destPath = join2(parentPath, name)
      mutated(input.path, destPath)
      relocated(input.path, destPath)
      void versions.relocate(source.rootId, source.rel, source.rootId, join2(parentOf(source.rel), name)).catch(() => {})
      return (await entryOf(destPath, dest))!
    },

    /** `onConflict`: error (default) · replace (the old item goes to the trash) · keepBoth (`name (2)`) · skip. */
    move: (input: { paths: string[]; to: string; onConflict?: ConflictMode }) => moveOrCopy(input.paths, input.to, "move", input.onConflict),
    copy: (input: { paths: string[]; to: string; onConflict?: ConflictMode }) => moveOrCopy(input.paths, input.to, "copy", input.onConflict),

    async trash(input: { paths: string[] }): Promise<TrashEntry[]> {
      const result: TrashEntry[] = []
      const changed: string[] = []
      try {
        for (const path of input.paths) {
          const source = await resolve(path)
          if (!source.rel) throw new FileManagerError("OUTSIDE_ROOT", tm("srvFiles.cantDeleteRoot"))
          result.push(await trashOne(path, source.abs, source.rootId, source.rel))
          changed.push(path)
        }
      } finally { if (changed.length) mutated(...changed) }
      return result
    },

    async trashList(): Promise<TrashEntry[]> {
      return [...(await loadTrash()).values()].map((entry) => ({ ...entry })).sort((a, b) => b.deletedAt - a.deletedAt)
    },

    async restore(input: { ids: string[] }): Promise<FileEntry[]> {
      const restored: FileEntry[] = []
      const cache = await loadTrash()
      try {
        for (const id of input.ids) {
          if (!TRASH_ID.test(id)) throw new FileManagerError("NOT_FOUND", tm("srvFiles.noTrashItem"))
          const meta = await readTrashMeta(id)
          if (!meta) throw new FileManagerError("NOT_FOUND", tm("srvFiles.noTrashItem"))
          const parentPath = parentOf(meta.originalPath)
          const { rootId, rel: parentRel } = split(parentPath)
          // Recreate missing parent folders (confined), then restore under a free name.
          let parent = roots.get(rootId)!.path
          for (const part of parentRel ? parentRel.split("/") : []) {
            parent = join(parent, validateName(part))
            try { if ((await lstat(parent)).isSymbolicLink()) throw new FileManagerError("OUTSIDE_ROOT", tm("srvFiles.pathUnavailable")) }
            catch (error) { if (!absent(error)) throw error; await mkdir(parent) }
          }
          const dir = await requireDir(parentPath)
          const name = await freeName(dir.abs, meta.name)
          await rename(join(trashDir, id, "item"), join(dir.abs, name))
          await rm(join(trashDir, id), { recursive: true, force: true })
          cache.delete(id)
          const entry = await entryOf(join2(parentPath, name), join(dir.abs, name))
          if (entry) restored.push(entry)
        }
      } finally { if (restored.length) mutated(...restored.map((entry) => entry.path)) }
      return restored
    },

    async purge(input: { ids?: string[] }): Promise<{ purged: number }> {
      const ids = input.ids ?? (await api.trashList()).map((entry) => entry.id)
      return { purged: await purgeIds(ids) }
    },

    /** Items deleted more than `trashRetentionMs` ago leave the trash for good. */
    async purgeExpired(now = Date.now()): Promise<{ purged: number }> {
      const expired = [...(await loadTrash()).values()].filter((entry) => entry.expiresAt <= now).map((entry) => entry.id)
      return { purged: await purgeIds(expired) }
    },

    /**
     * Name search under `path` (or every root): case-insensitive substring of
     * the item's name, filtered by kind, category, size and modification date.
     * Uses the name index when it is ready; walks the folders otherwise.
     */
    async search(input: SearchInput): Promise<FileEntry[]> {
      const needle = input.query.trim().toLocaleLowerCase("ru")
      const filtered = input.kind || input.categories?.length || input.minSize !== undefined || input.maxSize !== undefined
        || input.modifiedAfter !== undefined || input.modifiedBefore !== undefined
      if (!needle && !filtered) return []
      const limit = Math.min(input.limit ?? 200, 500)
      const starts = input.path ? [clean(input.path)] : [...roots.keys()]
      for (const start of starts) await requireDir(start)
      const catalog = options.catalog
      if (!catalog?.ready() || [...needle].length < 3) return walkSearch(input, needle, limit, starts)
      const scope = input.path ? split(input.path) : null
      const hits = catalog.searchNames({
        needle, rootId: scope?.rootId, prefix: scope?.rel || undefined, kind: input.kind,
        minSize: input.minSize, maxSize: input.maxSize, limit: Math.min(limit * 10, 5000),
      })
      // Closest names first: exact, then prefix, then shorter names.
      const score = (hit: NameCatalogHit) => {
        const name = basename(hit.relativePath).toLocaleLowerCase("ru")
        return (name === needle ? 0 : name.startsWith(needle) ? 1 : 2) * 10_000 + name.length
      }
      hits.sort((a, b) => score(a) - score(b))
      const found: FileEntry[] = []
      for (const hit of hits) {
        if (found.length >= limit) break
        const parts = hit.relativePath.split("/")
        if (!basename(hit.relativePath).toLocaleLowerCase("ru").includes(needle)) continue
        if (parts.some((part) => !visible(part, Boolean(input.showHidden)))) continue
        const path = `${hit.rootId}/${hit.relativePath}`
        let target
        try { target = await resolve(path) } catch {
          if (hit.kind === "dir") catalog.forgetDirectory?.(hit.rootId, hit.relativePath)
          continue
        }
        if (hidden(target.abs)) continue
        const entry = await entryOf(path, target.abs)
        if (!entry) { if (hit.kind === "dir") catalog.forgetDirectory?.(hit.rootId, hit.relativePath); continue }
        if (matchesFilters(entry, input)) found.push(entry)
      }
      return found
    },

    /**
     * Publish a local file (a committed upload) into `dir` (`relativeDir`
     * creates subfolders: folder uploads). With `consume` (the caller deletes
     * the source right after: a staged upload) the bytes are hard-linked when
     * the source is on the same mount, otherwise copied (reflink or an
     * in-kernel copy where the filesystem allows). `onConflict`:
     * keepBoth (default, numbered) · replace (the old file goes to the trash) · skip.
     */
    async importFile(input: { sourcePath: string; dir: string; name: string; relativeDir?: string; onConflict?: Exclude<ConflictMode, "error">; consume?: boolean }): Promise<FileEntry & { skipped?: boolean }> {
      const dir = input.relativeDir && validateRelativeDir(input.relativeDir).length ? (await api.mkdirp({ parent: input.dir, path: input.relativeDir })).path : clean(input.dir)
      const name = validateName(input.name)
      if (input.onConflict === "skip" || input.onConflict === "replace") {
        const existingPath = join2(dir, name)
        const existing = await resolve(existingPath, { mustExist: false })
        const info = await lstat(existing.abs).catch(() => null)
        if (info && input.onConflict === "skip") {
          const entry = await entryOf(existingPath, existing.abs)
          if (entry) return { ...entry, skipped: true }
        }
        if (info && input.onConflict === "replace") {
          await trashOne(existingPath, existing.abs, existing.rootId, existing.rel)
          mutated(existingPath)
        }
      }
      // Uploads are staged privately (0600); published files get the same mode as notes.
      return publishNew(dir, name, async (stage) => {
        // Never a shared inode with a source that stays: only a consumed source is linked.
        let linked = false
        if (input.consume) {
          try { await link(input.sourcePath, stage); linked = true } catch (error) {
            if (!["EXDEV", "EPERM", "EMLINK", "ENOTSUP", "EOPNOTSUPP"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error
          }
        }
        if (!linked) await copyFile(input.sourcePath, stage, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
        await chmod(stage, 0o644)
      })
    },

    /** Small bytes (a pasted image) into `dir` under a free name. */
    writeNewFile(input: { dir: string; name: string; data: Buffer }): Promise<FileEntry> {
      return publishNew(input.dir, input.name, (stage) => writeFile(stage, input.data, { flag: "wx", mode: 0o644 }))
    },

    /** «Новый файл»: any name, empty or with text; numbered on conflict. */
    createFile(input: { dir: string; name: string; text?: string }): Promise<FileEntry> {
      const data = Buffer.from(input.text ?? "", "utf8")
      if (data.length > MAX_TEXT_BYTES) throw new FileManagerError("TOO_LARGE", tm("srvFiles.fileTooBigEditor"))
      return publishNew(input.dir, input.name, (stage) => writeFile(stage, data, { flag: "wx", mode: 0o644 }))
    },

    /** A new markdown note `<title>.md` in `dir` (numbered on conflict). */
    createNote(input: { dir: string; title?: string; text?: string }): Promise<FileEntry> {
      const title = (input.title ?? "").trim() || tm("srvFiles.notes.newNote")
      const text = input.text ?? ""
      return publishNew(input.dir, `${noteFileStem(title)}.md`, (stage) => writeFile(stage, text, { flag: "wx", mode: 0o644 }))
    },

    /** The whole note with its revision (sha256 of the bytes). */
    async readNote(path: string): Promise<NoteContent> {
      const file = await api.openForRead(path)
      if (file.size > MAX_TEXT_BYTES) throw new FileManagerError("TOO_LARGE", tm("srvFiles.noteTooBigEditor"))
      const data = await readFile(file.abs)
      return { path: clean(path), name: file.name, text: data.toString("utf8"), revision: sha256Hex(data), mtimeMs: Math.round(file.mtimeMs), size: data.length }
    },

    /** Save a note only if it still has `baseRevision` (see `writeText`). */
    writeNote(input: { path: string; text: string; baseRevision: string }): Promise<{ revision: string; mtimeMs: number; size: number }> {
      return replaceContent(input.path, Buffer.from(input.text, "utf8"), input.baseRevision)
    },

    /**
     * Text preview and editor: up to `maxBytes` (default 512 KiB, at most 4 MiB);
     * `binary` when the head contains NUL. `revision` (sha256 of the whole
     * file) is set when the whole file was read and is text — it is the
     * `baseRevision` for `writeText`.
     */
    async readText(input: { path: string; maxBytes?: number }): Promise<{ path: string; name: string; text: string; truncated: boolean; binary: boolean; size: number; mtimeMs: number; revision: string | null }> {
      const file = await api.openForRead(input.path)
      const max = Math.min(input.maxBytes ?? 512 * 1024, MAX_TEXT_BYTES)
      const handle = await open(file.abs, constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const buffer = Buffer.alloc(Math.min(max, file.size))
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
        const head = buffer.subarray(0, bytesRead)
        const binary = head.subarray(0, 8000).includes(0)
        const truncated = file.size > bytesRead
        return {
          path: clean(input.path), name: file.name, text: binary ? "" : head.toString("utf8"), truncated, binary, size: file.size,
          mtimeMs: Math.round(file.mtimeMs), revision: !binary && !truncated ? sha256Hex(head) : null,
        }
      } finally { await handle.close() }
    },

    /** Save any text file (≤ 4 MiB) only if it still has `baseRevision`; CONFLICT otherwise. The replaced bytes become a version. */
    writeText(input: { path: string; text: string; baseRevision: string }): Promise<{ revision: string; mtimeMs: number; size: number }> {
      return replaceContent(input.path, Buffer.from(input.text, "utf8"), input.baseRevision)
    },

    /** Previous versions of a file, newest first. */
    async versions(path: string): Promise<FileVersion[]> {
      const target = await resolve(path)
      return versions.list(target.rootId, target.rel)
    },

    async readVersion(input: { path: string; id: string }): Promise<{ text: string; binary: boolean; size: number; savedAt: number }> {
      const target = await resolve(input.path, { mustExist: false })
      const data = await versions.read(target.rootId, target.rel, input.id)
      if (!data) throw new FileManagerError("NOT_FOUND", tm("srvFiles.noSuchVersion"))
      const binary = data.subarray(0, 8000).includes(0)
      return { text: binary ? "" : data.toString("utf8"), binary, size: data.length, savedAt: Number(input.id.split("-")[0]) }
    },

    /** Put a version back; the current bytes are kept as a version first. */
    async restoreVersion(input: { path: string; id: string }): Promise<{ revision: string; mtimeMs: number; size: number }> {
      const target = await resolve(input.path)
      const data = await versions.read(target.rootId, target.rel, input.id)
      if (!data) throw new FileManagerError("NOT_FOUND", tm("srvFiles.noSuchVersion"))
      const current = await readFile(target.abs)
      return replaceContent(input.path, data, sha256Hex(current), true)
    },

    /**
     * Permission bits like Plesk (`0o000`–`0o777`; setuid/setgid/sticky are
     * refused). `recursive` applies `mode` to folders and `filesMode` (default
     * `mode`) to files inside. Symbolic links are skipped, never followed.
     */
    async chmod(input: { paths: string[]; mode: number; recursive?: boolean; filesMode?: number }): Promise<{ changed: number; failed: number }> {
      const valid = (mode: number | undefined) => mode === undefined || (Number.isInteger(mode) && mode >= 0 && mode <= 0o777)
      if (!valid(input.mode) || !valid(input.filesMode)) throw new FileManagerError("INVALID_NAME", tm("srvFiles.badPermissions"))
      let changed = 0, failed = 0
      const apply = async (abs: string, depth: number): Promise<void> => {
        const info = await lstat(abs)
        if (info.isSymbolicLink()) return
        const mode = info.isDirectory() || depth === 0 ? input.mode : input.filesMode ?? input.mode
        if (info.isDirectory() || info.isFile()) {
          try { await chmod(abs, mode); changed++ } catch (error) {
            if (depth === 0) throw error
            failed++
          }
        }
        if (input.recursive && info.isDirectory()) {
          for (const dirent of await readdir(abs, { withFileTypes: true }).catch(() => [] as Dirent[])) {
            if (dirent.isSymbolicLink() || dirent.name.startsWith(".gora-")) continue
            await apply(join(abs, dirent.name), depth + 1).catch(() => { failed++ })
          }
        }
      }
      for (const path of input.paths) {
        const target = await resolve(path)
        if (!target.rel) throw new FileManagerError("OUTSIDE_ROOT", tm("srvFiles.cantChangeRootPerms"))
        await apply(target.abs, 0)
      }
      return { changed, failed }
    },

    /**
     * One chunk of a staged write (Finder through Gora's WebDAV disk), at its
     * byte offset: chunks may arrive in any order and be retried.
     */
    async writeIncoming(input: { id: string; offset: number; length: number; body: AsyncIterable<Uint8Array> }): Promise<void> {
      if (!Number.isSafeInteger(input.offset) || input.offset < 0 || !Number.isSafeInteger(input.length) || input.length < 0 || input.length > MAX_INCOMING_CHUNK_BYTES)
        throw new FileManagerError("TOO_LARGE", tm("srvFiles.badChunk"))
      const handle = await open(await incomingFile(input.id), constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
      try {
        let position = input.offset, received = 0
        for await (const chunk of input.body) {
          received += chunk.length
          if (received > input.length) throw new FileManagerError("TOO_LARGE", tm("srvFiles.chunkTooLong"))
          let done = 0
          while (done < chunk.length) done += (await handle.write(chunk, done, chunk.length - done, position + done)).bytesWritten
          position += chunk.length
        }
        if (received !== input.length) throw new FileManagerError("TOO_LARGE", tm("srvFiles.chunkIncomplete"))
      } finally { await handle.close() }
    },

    /**
     * Publish a staged write at `path`. `base` is the version the writer saw
     * (`fileVersion`), or null for a new file: when the file there changed or
     * appeared meanwhile, CONFLICT and the staged bytes stay for a retry under
     * another name. A replace is an atomic rename over the old file.
     */
    async commitIncoming(input: { id: string; path: string; size: number; base: string | null }): Promise<FileEntry> {
      const source = await incomingFile(input.id)
      const info = await lstat(source).catch(() => null)
      // An empty file is never chunked: create it here.
      if (!info && input.size === 0) await writeFile(source, "", { flag: "wx", mode: 0o600 })
      else if (!info?.isFile() || info.size !== input.size) throw new FileManagerError("CONFLICT", tm("srvFiles.uploadIncomplete"))
      const parts = clean(input.path).split("/"), wanted = parts.pop() ?? ""
      if (parts.length === 0) throw new FileManagerError("OUTSIDE_ROOT", tm("srvFiles.noFilesInRoot"))
      const dirPath = parts.join("/"), dir = await requireDir(dirPath)
      const name = validateName(wanted)
      const target = join(dir.abs, name), stage = join(dir.abs, `.gora-write-${randomUUID()}`)
      const conflictError = () => new FileManagerError("CONFLICT", tm("srvFiles.changedElsewhere"))
      const current = await lstat(target).catch((error) => { if (absent(error)) return null; throw error })
      if (current && (!current.isFile() || input.base === null || fileVersion(current.size, current.mtimeMs) !== input.base)) throw conflictError()
      try { await rename(source, stage) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error
        await copyFile(source, stage, constants.COPYFILE_EXCL); await rm(source, { force: true })
      }
      try {
        await chmod(stage, current ? current.mode & 0o777 : 0o644)
        if (current) {
          const again = await lstat(target).catch(() => null)
          if (!again?.isFile() || fileVersion(again.size, again.mtimeMs) !== input.base) { await rename(stage, source); throw conflictError() }
          await rename(stage, target)
        } else {
          try { await link(stage, target) } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "EEXIST") { await rename(stage, source); throw conflictError() }
            throw error
          }
        }
      } finally { await unlink(stage).catch(() => {}) }
      mutated(join2(dirPath, name))
      return (await entryOf(join2(dirPath, name), target))!
    },

    /**
     * Replace an existing file's bytes with a local file (a committed upload:
     * «Открыть в приложении» saved on the Mac). `base` is the version the
     * writer saw (`fileVersion`); a file changed meanwhile is a CONFLICT and
     * nothing is written, unless it already holds exactly these bytes (a
     * retried save whose answer was lost: answered as done). Text files keep
     * the old bytes as a version (autosave interval honoured), other files in
     * the trash at most every 30 minutes. Indexed files are committed through
     * the shared-file index (Samba-cooperating); others by an atomic rename.
     * `consume` links the source like `importFile`. The mode stays.
     */
    async replaceFile(input: { sourcePath: string; path: string; base: string; consume?: boolean }): Promise<FileEntry> {
      const path = clean(input.path)
      const target = await resolve(path)
      const before = replacing.get(target.abs) ?? Promise.resolve()
      const run = before.catch(() => {}).then(() => replaceOnce(input, path, target))
      replacing.set(target.abs, run)
      try { return await run } finally { if (replacing.get(target.abs) === run) replacing.delete(target.abs) }
    },

    /** Drop a staged write (Finder cancelled the copy). */
    async abortIncoming(id: string): Promise<void> { await rm(await incomingFile(id), { force: true }) },

    /** A confined regular file for streaming (HTTP raw/thumb). */
    async openForRead(path: string): Promise<{ abs: string; size: number; mtimeMs: number; mime: string; name: string }> {
      const target = await resolve(path)
      const info = await lstat(target.abs)
      if (!info.isFile()) throw new FileManagerError("NOT_A_FILE", tm("srvFiles.notFile"))
      return { abs: target.abs, size: info.size, mtimeMs: info.mtimeMs, mime: mimeFromName(basename(target.abs)), name: basename(target.abs) }
    },

    /** Absolute server path of an item (for "attach to chat"). */
    async absolutePath(path: string): Promise<string> { return (await resolve(path)).abs },

    /** A confined existing item: `{ abs, rootId, rel, kind }` (for archive jobs and folder sizes). */
    async locate(path: string): Promise<{ abs: string; rootId: string; rel: string; path: string; kind: "dir" | "file" }> {
      const target = await resolve(path)
      const info = await lstat(target.abs)
      if (!info.isFile() && !info.isDirectory()) throw new FileManagerError("NOT_A_FILE", tm("srvFiles.notFileOrFolder"))
      return { abs: target.abs, rootId: target.rootId, rel: target.rel, path: clean(path), kind: info.isDirectory() ? "dir" : "file" }
    },

    /** Publish a staged file (filled by `fill` at the given stage path) into `dir` under a free name. */
    publishFile: (dir: string, name: string, fill: (stage: string) => Promise<void>) => publishNew(dir, name, fill),

    /**
     * Move a staged folder (`stageAbs`, which must be a `.gora-*` directory
     * directly inside `dir`) to a free name in `dir`.
     */
    async publishDirectory(dir: string, stageAbs: string, wanted: string): Promise<FileEntry> {
      const target = await requireDir(dir)
      if (join(stageAbs, "..") !== target.abs || !basename(stageAbs).startsWith(".gora-")) throw new FileManagerError("OUTSIDE_ROOT", tm("srvFiles.pathUnavailable"))
      const name0 = validateName(wanted)
      for (let n = 1; n < 10_000; n++) {
        const name = n === 1 ? name0 : numberedName(name0, n)
        const dest = join(target.abs, name)
        if (await lstat(dest).then(() => true, (error) => { if (absent(error)) return false; throw error })) continue
        // rename(2) of a directory onto a missing name; a racing creator makes it fail (ENOTEMPTY/EEXIST) and we try the next name.
        try { await rename(stageAbs, dest) } catch (error) {
          if (["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) continue
          throw error
        }
        mutated(join2(dir, name))
        return (await entryOf(join2(dir, name), dest))!
      }
      throw new FileManagerError("EXISTS", tm("srvFiles.tooManySameName"))
    },

    /** Tell the index that these paths changed (archive jobs). */
    notifyChanged: (...paths: string[]) => mutated(...paths),

    /** Is the name visible in listings? */
    isVisibleName: (name: string, showHidden = false) => visible(name, showHidden),

    /** Absolute paths of the roots (for disk usage and content search). */
    async rootPaths(): Promise<Array<{ id: string; label: string; abs: string }>> {
      return Promise.all([...roots.values()].map(async (root) => ({ id: root.id, label: rootLabelOf(root), abs: await rootReal(root.id) })))
    },

    /** Periodic upkeep: expired trash, old versions, abandoned staged writes. */
    async maintain(): Promise<void> {
      await api.purgeExpired().catch(() => {})
      await versions.prune().catch(() => {})
      await pruneIncoming(true).catch(() => {})
    },

    filesRoot: options.filesRoot,
    catalog: options.catalog,
  }
  return api
}

export type FileManager = ReturnType<typeof createFileManager>
