/**
 * Approved project roots of a runtime (server-runtime slice S16, design
 * "Connection and transport": project creation never receives a Mac path as
 * server cwd; paths resolve inside the server's approved roots).
 *
 * A device (a desktop talking to the headless server) may only register,
 * locate or browse directories under these roots; the local renderer and
 * internal callers are unrestricted, so local mode is unchanged.
 *
 * Roots: `GORA_APPROVED_ROOTS` (path-list, `:`-separated) when set, else the
 * documented layout — the profile's Home workspace, the shared files tree
 * (`GORA_FILES_ROOT`, else `<profile>/../files`: `/srv/gora/files/
 * {workspaces,library}` next to `/srv/gora/profile`), `~/workspaces` and the
 * old GitHub clone directory `~/.gora/repos`. `GORA_PROJECTS_ROOT`, when set,
 * is approved too. Only roots that exist take part; checks use realpath on
 * both sides (symlink-safe).
 *
 * New projects (`projects.createNew`) go to `projectsRoot()`:
 * `GORA_PROJECTS_ROOT`, else `<files>/workspaces`, else `~/workspaces`, else
 * the first approved root.
 */
import { trpcErrorWithData } from "./trpc/error-data"
import { FILE_PATH_UNAVAILABLE } from "../../shared/file-error-causes"
import { TRPCError } from "@trpc/server"
import { readdirSync, realpathSync, statSync } from "node:fs"
import { basename, delimiter, dirname, join, relative, resolve, sep } from "node:path"
import { getRuntime } from "../runtime"
import { isInsideRootSync } from "./assets/confine"
import type { CallerIdentity } from "./trpc"
import { tm } from "./i18n"

export const APPROVED_ROOTS_ENV = "GORA_APPROVED_ROOTS"
export const PROJECTS_ROOT_ENV = "GORA_PROJECTS_ROOT"
export const FILES_ROOT_ENV = "GORA_FILES_ROOT"

export interface ServerDirectoryItem {
  /** Folder name, or a human label for a top-level place («Проекты»). */
  name: string
  path: string
  isDirectory: true
  /** Explanation under a top-level place. */
  description?: string
}

export interface ServerDirectoryListing {
  /** Approved roots that exist on this runtime. */
  roots: string[]
  /** Real path of the listed directory; null when the top-level places are listed. */
  currentPath: string | null
  /** Parent directory, or null at a root (never above a root). */
  parentPath: string | null
  /** Human name of the listed directory («Проекты», «Home ассистента», or its folder name). */
  currentLabel: string | null
  /** Folders inside `currentPath`, or the top-level places (projects root first, with labels). */
  items: ServerDirectoryItem[]
  /** False for a root itself (registering `/srv/gora/files` as one project is refused). */
  canSelect: boolean
  /** `fileManager.*` path of `currentPath` when «Новая папка» can create inside it, else null. */
  fileManagerPath: string | null
}

/** The shared files tree of the server (`GORA_FILES_ROOT`, else `<profile>/../files`). */
export function filesRootPath(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env[FILES_ROOT_ENV] ?? join(dirname(getRuntime().host.paths.profileRoot), "files"))
}

/** The assistant's Home workspace (the «Home» project). */
export function homeWorkspacePath(): string {
  return resolve(join(getRuntime().host.paths.userData, "home"))
}

/** Candidate roots in priority order (may include missing directories). */
export function approvedProjectRootCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const { paths } = getRuntime().host
  const configured = env[APPROVED_ROOTS_ENV]
  const candidates = configured
    ? configured.split(delimiter).map((entry) => entry.trim()).filter(Boolean)
    : [
        homeWorkspacePath(),
        join(dirname(paths.profileRoot), "files"),
        ...(env[FILES_ROOT_ENV] ? [env[FILES_ROOT_ENV]!] : []),
        join(paths.home, "workspaces"),
        join(paths.home, ".gora", "repos"),
      ]
  if (env[PROJECTS_ROOT_ENV]?.trim()) candidates.push(env[PROJECTS_ROOT_ENV]!.trim())
  const seen = new Set<string>()
  const roots: string[] = []
  for (const candidate of candidates) {
    const absolute = resolve(candidate)
    if (seen.has(absolute)) continue
    seen.add(absolute)
    roots.push(absolute)
  }
  return roots
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** Approved roots that exist as directories. */
export function approvedProjectRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  return approvedProjectRootCandidates(env).filter(isDirectory)
}

/**
 * Where new projects are created: `GORA_PROJECTS_ROOT` (created on demand),
 * else `<files>/workspaces`, else `~/workspaces`, else the first approved
 * root that is not the assistant's Home workspace (new projects never land
 * inside the «Home» project), else `~/workspaces` created on demand when it
 * is an approved candidate; null when none of this applies.
 */
export function projectsRoot(env: NodeJS.ProcessEnv = process.env): string | null {
  const configured = env[PROJECTS_ROOT_ENV]?.trim()
  if (configured) return resolve(configured)
  const workspaces = join(filesRootPath(env), "workspaces")
  if (isDirectory(workspaces)) return workspaces
  const homeWorkspaces = resolve(join(getRuntime().host.paths.home, "workspaces"))
  if (isDirectory(homeWorkspaces)) return homeWorkspaces
  const home = homeWorkspacePath()
  const other = approvedProjectRoots(env).find((root) => root !== home)
  if (other) return other
  return approvedProjectRootCandidates(env).includes(homeWorkspaces) ? homeWorkspaces : approvedProjectRoots(env)[0] ?? null
}

function real(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

/** Human label of a top-level place, or null for an ordinary folder. */
export function placeLabel(path: string, env: NodeJS.ProcessEnv = process.env): { name: string; description: string } | null {
  const target = real(path) ?? resolve(path)
  const same = (other: string | null) => other !== null && (real(other) ?? resolve(other)) === target
  if (same(projectsRoot(env))) return { name: tm("srvFiles.roots.projectsName"), description: tm("srvFiles.roots.projectsDesc") }
  if (same(homeWorkspacePath())) return { name: tm("srvFiles.roots.homeName"), description: tm("srvFiles.roots.homeDesc") }
  if (same(filesRootPath(env))) return { name: tm("srvFiles.roots.filesName"), description: tm("srvFiles.roots.filesDesc") }
  if (same(join(getRuntime().host.paths.home, ".gora", "repos"))) return { name: tm("srvFiles.roots.reposName"), description: tm("srvFiles.roots.reposDesc") }
  return null
}

function outsideRoots(): TRPCError {
  // Not FORBIDDEN: the phone reads that code as a lost device access. `data.cause` says why (file-error-causes.ts).
  return trpcErrorWithData("BAD_REQUEST", tm("srvFiles.roots.outside"), { cause: FILE_PATH_UNAVAILABLE })
}

/**
 * The real path of `path` when it exists and lies inside (or is) an approved
 * root; throws BAD_REQUEST (cause FILE_PATH_UNAVAILABLE) otherwise, NOT_FOUND when it does not exist.
 */
export function resolveApprovedPath(path: string): { real: string; root: string } {
  if (typeof path !== "string" || path.trim() === "" || path.includes("\0")) {
    throw new TRPCError({ code: "BAD_REQUEST", message: tm("srvFiles.roots.pathRequired") })
  }
  let resolved: string
  try {
    resolved = realpathSync(path)
  } catch {
    throw new TRPCError({ code: "NOT_FOUND", message: tm("srvFiles.roots.noSuchFolder") })
  }
  for (const root of approvedProjectRoots()) {
    let realRoot: string
    try {
      realRoot = realpathSync(root)
    } catch {
      continue
    }
    if (resolved === realRoot || isInsideRootSync(realRoot, resolved)) return { real: resolved, root: realRoot }
  }
  throw outsideRoots()
}

/**
 * Validate a project path a caller supplied: devices (and agent tokens) are confined to the
 * approved roots (the path must exist there); other identities keep today's
 * behaviour. A root itself is refused as a project (`allowRoot` for a clone
 * destination, which is a parent folder). Returns the path as given so stored
 * project paths stay the caller's spelling.
 */
export function assertApprovedProjectPath(path: string, identity: CallerIdentity, options: { allowRoot?: boolean } = {}): string {
  if (identity.kind !== "device" && identity.kind !== "agent") return path
  const { real: resolved } = resolveApprovedPath(path)
  if (!statSync(resolved).isDirectory()) {
    throw new TRPCError({ code: "BAD_REQUEST", message: tm("srvFiles.notFolder") })
  }
  if (!options.allowRoot && isRootItself(resolved)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: tm("srvFiles.roots.cantAddWhole") })
  }
  return path
}

/**
 * An approved root, the shared files tree or the projects root: never one
 * project. The Home workspace is a root too, but it already is the «Home»
 * project, so registering it again only answers that project (`includeHome`
 * refuses it in the browser).
 */
function isRootItself(resolved: string, includeHome = false): boolean {
  const projects = projectsRoot()
  const home = real(homeWorkspacePath())
  return [...approvedProjectRoots(), filesRootPath(), ...(projects ? [projects] : [])]
    .map((root) => real(root))
    .some((root) => root !== null && root === resolved && (includeHome || root !== home))
}

/** `fileManager` path («workspaces/…», «library/…») of a directory in the shared files tree, else null. */
function fileManagerPathOf(resolved: string): string | null {
  const files = real(filesRootPath())
  if (!files) return null
  for (const rootId of ["workspaces", "library"]) {
    const rootReal = real(join(files, rootId))
    if (!rootReal) continue
    if (resolved === rootReal) return rootId
    const rel = relative(rootReal, resolved)
    if (rel && !rel.startsWith("..") && !rel.startsWith(sep) && !rel.split(sep).some((part) => part.startsWith("."))) {
      return `${rootId}/${rel.split(sep).join("/")}`
    }
  }
  return null
}

/** Top-level places: the projects root first, then the approved roots, each with a label. */
function topLevelItems(roots: string[]): ServerDirectoryItem[] {
  const items: ServerDirectoryItem[] = []
  const seen = new Set<string>()
  const add = (path: string) => {
    const key = real(path) ?? resolve(path)
    if (seen.has(key) || !isDirectory(path)) return
    seen.add(key)
    const label = placeLabel(path)
    items.push({ name: label?.name ?? (basename(path) || path), path, isDirectory: true, ...(label ? { description: label.description } : { description: path }) })
  }
  const projects = projectsRoot()
  if (projects) add(projects)
  for (const root of roots) add(root)
  return items
}

/** Directory browser over the approved roots (`projects.listServerDirectories`). */
export function listApprovedDirectories(path?: string | null): ServerDirectoryListing {
  const roots = approvedProjectRoots()
  if (!path) {
    return { roots, currentPath: null, parentPath: null, currentLabel: null, items: topLevelItems(roots), canSelect: false, fileManagerPath: null }
  }
  const { real: resolved, root } = resolveApprovedPath(path)
  if (!statSync(resolved).isDirectory()) {
    throw new TRPCError({ code: "BAD_REQUEST", message: tm("srvFiles.notFolder") })
  }
  // Real directories only: a symlink is followed (and confined) when the
  // caller navigates into it, never listed as if it were inside the root.
  const items = readdirSync(resolved, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith(".") && entry.isDirectory())
    .map((entry) => ({ name: entry.name, path: join(resolved, entry.name), isDirectory: true as const }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return {
    roots,
    currentPath: resolved,
    parentPath: resolved === root ? null : dirname(resolved),
    currentLabel: placeLabel(resolved)?.name ?? basename(resolved),
    items,
    canSelect: !isRootItself(resolved, true),
    fileManagerPath: fileManagerPathOf(resolved),
  }
}
