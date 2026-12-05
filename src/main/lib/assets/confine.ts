/**
 * Path confinement for managed assets (server-runtime slice S15, plan §7).
 *
 * Every file the asset layer touches is addressed by a *relative* path under
 * one approved root. Resolution is lexical first (no absolute paths, no `..`
 * segments, no NUL) and then physical: both the root and the candidate are
 * `realpath`ed so a symlink planted inside the root cannot point outside it
 * (generalises the check that `space-library.openSpaceSource` used to do by
 * hand). Nothing here imports `electron`; the server bundle uses it too.
 */
import { realpathSync, statSync } from "node:fs"
import { isAbsolute, join, relative, sep } from "node:path"

/** Asset ids are lowercase base36/hex (see `createAssetId`), never path-like. */
export const ASSET_ID_PATTERN = /^[a-z0-9]{8,64}$/
/** Kinds name a directory under the assets root: `diary-attachment`, `space-source`, … */
export const ASSET_KIND_PATTERN = /^[a-z][a-z0-9-]{0,31}$/

export class ConfinementError extends Error {
  readonly code = "PATH_OUTSIDE_ROOT" as const

  constructor(message = "Path escapes the managed root") {
    super(message)
    this.name = "ConfinementError"
  }
}

/** True when `candidate` is lexically strictly inside `root` (both absolute, normalised). */
function lexicallyInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * A relative path the asset layer is willing to resolve: non-empty, relative,
 * forward-slash separated, no empty/`.`/`..` segments, no NUL, no backslash.
 */
export function assertSafeRelativePath(rel: string): void {
  if (typeof rel !== "string" || rel.length === 0 || rel.length > 1024) {
    throw new ConfinementError("Relative path is empty or too long")
  }
  if (rel.includes("\0") || rel.includes("\\")) {
    throw new ConfinementError("Relative path contains forbidden characters")
  }
  if (rel.startsWith("/") || isAbsolute(rel)) {
    throw new ConfinementError("Relative path must not be absolute")
  }
  for (const segment of rel.split("/")) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new ConfinementError("Relative path contains an empty or dot segment")
    }
  }
}

/**
 * Resolve `rel` inside `root` and return the real, existing path of the
 * target. Throws `ConfinementError` when the path is malformed, when the
 * lexical join leaves the root, or when the physical target (after following
 * symlinks) is not strictly inside the real root. Missing files surface as
 * the underlying ENOENT so callers can tell "absent" from "forbidden".
 */
export function resolveInsideRootSync(root: string, rel: string): string {
  assertSafeRelativePath(rel)
  const realRoot = realpathSync(root)
  const candidate = join(realRoot, ...rel.split("/"))
  if (!lexicallyInside(realRoot, candidate)) {
    throw new ConfinementError()
  }
  const target = realpathSync(candidate)
  if (!lexicallyInside(realRoot, target)) {
    throw new ConfinementError()
  }
  return target
}

/**
 * True when the existing absolute path `absPath` physically lives strictly
 * inside `root` (symlinks resolved on both sides). False for missing paths.
 */
export function isInsideRootSync(root: string, absPath: string): boolean {
  try {
    const realRoot = realpathSync(root)
    const target = realpathSync(absPath)
    return lexicallyInside(realRoot, target)
  } catch {
    return false
  }
}

/** True when `path` exists and is a regular file. */
export function isRegularFileSync(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** Keep a user-supplied file name portable: ASCII-safe subset, bounded length, never empty. */
export function safeFileName(name: string): string {
  const base = (name ?? "").split(/[\\/]/).pop() ?? ""
  const cleaned = base.replace(/[^\w.\- ()[\]]+/g, "_").replace(/^\.+/, "").slice(0, 120)
  return cleaned || "file"
}

/** On-disk layout under the assets root: `<kind>/<id>/<safeName>` (forward slashes). */
export function assetRelativePath(kind: string, id: string, name: string): string {
  if (!ASSET_KIND_PATTERN.test(kind)) throw new ConfinementError(`Invalid asset kind "${kind}"`)
  if (!ASSET_ID_PATTERN.test(id)) throw new ConfinementError("Invalid asset id")
  return `${kind}/${id}/${safeFileName(name)}`
}
