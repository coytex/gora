/**
 * Validation of every file argument the Blender MCP accepts. The tools never
 * take a free path for writing: names become files inside `<project>/blender`,
 * and the few explicit paths (import/export) must stay inside the project
 * folder (write) or the project folder / tools folder (read). Symlinks are
 * resolved first, so a link inside the project cannot lead out of it.
 * (`run_python` is a separate matter: it is arbitrary code, like an agent shell.)
 */
import { lstatSync, realpathSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"

export class PathValidationError extends Error {}

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/** A scene / output label: a plain file name stem, never a path. */
export function safeName(raw: string | undefined, fallback: string): string {
  const value = (raw ?? "").trim().replace(/\.blend1?$/i, "")
  if (!value) return fallback
  if (!NAME_PATTERN.test(value) || value.includes("..")) {
    throw new PathValidationError(`Invalid name "${raw}": use letters, digits, ".", "_" or "-" (max 64), no slashes.`)
  }
  return value
}

/** Whether anything (a file, a folder or a symlink, even a dangling one) exists at `path`. */
function present(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") return false
    throw error
  }
}

/**
 * The real path of `path`, resolving symlinks in its existing part. A symlink
 * whose target does not exist is refused: it looks like a missing file, but a
 * writer would create the target wherever the link points.
 */
export function canonical(path: string): string {
  let existing = resolve(path)
  const rest: string[] = []
  while (!present(existing)) {
    const parent = dirname(existing)
    if (parent === existing) break
    rest.unshift(basename(existing))
    existing = parent
  }
  let real = existing
  if (present(existing)) {
    try {
      real = realpathSync(existing)
    } catch {
      throw new PathValidationError(`"${existing}" is a symlink to a missing target: refused.`)
    }
  }
  return rest.length ? join(real, ...rest) : real
}

export function isInside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel) && !rel.startsWith(`..${sep}`))
}

/**
 * An absolute, canonical path for `input` (relative ones start at `base`) that
 * lies inside one of `roots`; otherwise a PathValidationError.
 */
export function resolveInside(roots: readonly string[], input: string, base: string): string {
  if (typeof input !== "string" || !input.trim()) throw new PathValidationError("Path is empty.")
  if (input.includes("\0")) throw new PathValidationError("Path contains a NUL byte.")
  const absolute = isAbsolute(input) ? resolve(input) : resolve(base, input)
  const real = canonical(absolute)
  const realRoots = roots.map((root) => canonical(root))
  if (!realRoots.some((root) => isInside(root, real))) {
    throw new PathValidationError(`Path "${input}" is outside the allowed folders (${realRoots.join(", ")}).`)
  }
  return real
}

export const IMPORT_FORMATS = ["glb", "gltf", "fbx", "obj", "stl", "ply", "usd", "usda", "usdc", "usdz"] as const
export const EXPORT_FORMATS = ["glb", "gltf", "fbx", "obj", "stl", "usd"] as const
export type ImportFormat = (typeof IMPORT_FORMATS)[number]
export type ExportFormat = (typeof EXPORT_FORMATS)[number]

export function extensionOf(path: string): string {
  const dot = path.lastIndexOf(".")
  return dot > 0 ? path.slice(dot + 1).toLowerCase() : ""
}

export function importFormatOf(path: string): ImportFormat {
  const ext = extensionOf(path)
  if ((IMPORT_FORMATS as readonly string[]).includes(ext)) return ext as ImportFormat
  throw new PathValidationError(`Cannot import ".${ext}": supported ${IMPORT_FORMATS.join(", ")}.`)
}
