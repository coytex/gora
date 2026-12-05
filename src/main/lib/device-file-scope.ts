/**
 * Path scope of a device's role (src/shared/device-roles.ts `fileScope`).
 *
 * File procedures (`files.*`, `fileManager.*`, `/files`), the terminal's
 * working directory / directory listing and every absolute path in a
 * restricted device's input (src/main/lib/trpc/device-input-guard.ts) are
 * checked here. For anyone but a device whose role restricts paths this is a
 * no-op, so the owner, the local renderer and internal callers keep today's
 * behaviour.
 *
 * For a restricted device the path is resolved with `realpath` (a symlink is
 * judged by its target; a path that does not exist yet by its nearest
 * existing ancestor; a dangling symlink is refused) and must:
 *
 *  1. lie inside one of the scope's roots:
 *     - `projects`: the projects root, registered projects and chat
 *       worktrees, the approved project roots outside the shared Files tree,
 *       plus (only with chats access) the pasted-text folders of Claude
 *       sessions and Claude's plan folder, and (only with hub access) the
 *       Hub's Home workspace;
 *     - `files-and-projects`: the above plus the two drive roots of the
 *       shared Files tree (`library`, `workspaces`);
 *  2. not be a sensitive file: the server user's hidden home entries
 *     (`~/.claude.json`, `~/.codex`, `~/.config`, …), keys, credentials,
 *     `.env` files, databases, `.git` internals, the file manager's own
 *     `.gora-*` folders;
 *  3. for writes, not touch agent or tool configuration (`.claude`,
 *     `.mcp.json`, `.codex`, `.cursor`, `.sphere`, `.vscode`) unless the
 *     role grants `settings` in full.
 */
import { lstatSync, realpathSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { terminalScopeOf, type DeviceFileScope, type DevicePermissions } from "../../shared/device-roles"
import { getRuntime } from "../runtime"
import { chats, getDatabase, projects } from "./db"
import { isPathHiddenFrom, isPrivatePath, privateProjectIds } from "./project-visibility"

/** Fails closed when a private project exists but cannot be checked; no database (tests) means none. */
function inPrivateProject(resolved: string): boolean {
  try { return isPrivatePath(resolved) } catch { return false }
}
import { approvedProjectRoots, filesRootPath, homeWorkspacePath, projectsRoot } from "./project-roots"
import type { Context } from "./trpc"
import { deviceRoleForbidden } from "./trpc/device-access"

type ScopeContext = Pick<Context, "identity" | "devicePermissions" | "deviceRoleValue">
type Scope = Exclude<DeviceFileScope, "server">

export interface DevicePathOptions {
  /** Check against the terminal's scope (the file scope, or `projects` when files are off). */
  terminal?: boolean
  /** The call writes, renames or deletes at this path. */
  write?: boolean
}

/** The scope a call is confined to, or null when it is not confined. */
export function deviceScopeOf(ctx: ScopeContext, options: { terminal?: boolean } = {}): Scope | null {
  const confined = ctx.identity.kind === "device" || (ctx.identity.kind === "agent" && Boolean(ctx.identity.deviceId))
  if (!confined || !ctx.devicePermissions) return null
  const scope = options.terminal ? terminalScopeOf(ctx.devicePermissions) : ctx.devicePermissions.fileScope
  return scope === "server" ? null : scope
}

function real(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

function inside(root: string, candidate: string): boolean {
  if (root === candidate) return true
  const rel = relative(root, candidate)
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

function inProjectHiddenFromMember(resolved: string, memberId: string): boolean {
  try { return isPathHiddenFrom({ owner: false, memberId }, resolved) } catch { return true }
}

/** Registered project paths and chat worktrees (empty when there is no database, e.g. in some tests). */
function registeredPaths(): string[] {
  try {
    const db = getDatabase()
    // Private projects never open for a restricted device (their folders are no scope root).
    const privateIds = privateProjectIds(db)
    const projectPaths = db.select({ id: projects.id, path: projects.path }).from(projects).all().filter((row) => !privateIds.has(row.id)).map((row) => row.path)
    const worktrees = db
      .select({ path: chats.worktreePath, projectId: chats.projectId })
      .from(chats)
      .all()
      .filter((row) => !privateIds.has(row.projectId))
      .map((row) => row.path)
      .filter((path): path is string => typeof path === "string" && path.length > 0)
    return [...projectPaths, ...worktrees]
  } catch {
    return []
  }
}

/** Places a root may never contain (it would open the whole profile, the home or the disk). */
function protectedPlaces(): string[] {
  const { paths } = getRuntime().host
  return [paths.profileRoot, paths.data, paths.home, dirname(paths.profileRoot), sep]
    .map((path) => real(path) ?? resolve(path))
}

const DEFAULT_PERMISSIONS_FOR_ROOTS: Pick<DevicePermissions, "areas"> = {
  areas: { chats: "none", projects: "none", terminal: "none", files: "none", hub: "none", personal: "none", team: "none", settings: "none", devices: "none", mac: "none", vault: "none" },
}

const rootsCache = new Map<string, { at: number; roots: string[] }>()
const ROOTS_CACHE_MS = 2_000

/** Real paths of the roots of `scope` (missing directories left out); cached for 2 s (zips check every entry). */
export function scopeRoots(scope: Scope, permissions: Pick<DevicePermissions, "areas"> = DEFAULT_PERMISSIONS_FOR_ROOTS): string[] {
  const key = `${scope}|${permissions.areas.hub}|${permissions.areas.chats}`
  const cached = rootsCache.get(key)
  const now = Date.now()
  if (cached && now - cached.at < ROOTS_CACHE_MS) return cached.roots
  const roots = computeScopeRoots(scope, permissions)
  if (rootsCache.size > 32) rootsCache.clear()
  rootsCache.set(key, { at: now, roots })
  return roots
}

function computeScopeRoots(scope: Scope, permissions: Pick<DevicePermissions, "areas">): string[] {
  const { paths } = getRuntime().host
  const files = real(filesRootPath()) ?? resolve(filesRootPath())
  const home = real(homeWorkspacePath()) ?? resolve(homeWorkspacePath())
  const blocked = protectedPlaces()
  const roots = new Set<string>()
  const add = (candidate: string | null | undefined, options: { allowHome?: boolean } = {}) => {
    if (typeof candidate !== "string" || !isAbsolute(candidate)) return
    const resolved = real(candidate)
    if (!resolved) return
    // The Hub's Home workspace is the hub's data: only with hub access.
    if (resolved === home && !options.allowHome) return
    // Never a root that is, or contains, the profile, the home or the disk.
    if (blocked.some((place) => inside(resolved, place))) return
    // The shared Files tree (or anything above it) opens only through its drive roots.
    if (inside(resolved, files)) return
    roots.add(resolved)
  }
  add(projectsRoot())
  for (const path of registeredPaths()) add(path)
  for (const root of approvedProjectRoots()) add(root)
  if (permissions.areas.hub !== "none") {
    const resolved = real(homeWorkspacePath())
    // Only a Home workspace that is a folder of its own, never the server user's home itself.
    if (resolved && !protectedPlaces().includes(resolved)) roots.add(resolved)
  }
  if (permissions.areas.chats !== "none") {
    const plans = real(join(paths.home, ".claude", "plans"))
    if (plans) roots.add(plans)
  }
  if (scope === "files-and-projects") {
    for (const drive of ["library", "workspaces"]) {
      const resolved = real(join(files, drive))
      if (resolved) roots.add(resolved)
    }
  }
  return [...roots]
}

/**
 * The real path `path` stands for: its realpath when it exists, else the
 * realpath of its nearest existing ancestor joined with the rest. Null for a
 * relative path, a NUL byte, a dangling symlink (or a loop) anywhere on the
 * way, or a path with no existing ancestor.
 */
export function resolveForScope(path: string): string | null {
  if (typeof path !== "string" || path.length === 0 || path.includes("\0") || !isAbsolute(path)) return null
  let current = resolve(path)
  const rest: string[] = []
  for (;;) {
    const resolved = real(current)
    if (resolved) return rest.length ? join(resolved, ...rest.reverse()) : resolved
    // It exists (lstat sees it) yet does not resolve: a dangling link or a loop.
    try {
      lstatSync(current)
      return null
    } catch {
      // ENOENT: keep walking up.
    }
    const parent = dirname(current)
    if (parent === current) return null
    rest.push(basename(current))
    current = parent
  }
}

const SENSITIVE_SEGMENTS = new Set([".ssh", ".gnupg", ".aws", ".kube", ".docker", ".git", ".password-store"])
const SENSITIVE_NAME = [
  /^\.env(\..*)?$/i,
  /\.env$/i,
  /^\.envrc$/i,
  /\.(pem|key|p12|pfx|jks|keystore|kdbx|keychain|token|db|sqlite|sqlite3)$/i,
  /\.(db|sqlite|sqlite3)-(wal|shm|journal)$/i,
  /^(signing|keystore|secrets?)\.properties$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /^\.(git-credentials|netrc|npmrc|pypirc|pgpass)$/i,
  /^(auth|credentials|secrets?)\.json$/i,
  /^\.claude\.json$/i,
]
const CONFIG_SEGMENTS = new Set([".claude", ".codex", ".cursor", ".sphere", ".vscode", ".husky", ".githooks", ".devcontainer"])
const CONFIG_NAME = [/^\.mcp\.json$/i]

/** True when `resolved` (a real path inside a scope root) is a sensitive file for a restricted device. */
function isSensitive(resolved: string, roots: readonly string[]): boolean {
  const { paths } = getRuntime().host
  const segments = resolved.split(sep).filter(Boolean)
  if (segments.some((segment) => SENSITIVE_SEGMENTS.has(segment) || segment.startsWith(".gora-"))) return true
  const name = basename(resolved)
  if (SENSITIVE_NAME.some((pattern) => pattern.test(name))) return true
  // Hidden entries of the server user's home (credentials, tool configs), unless a root lies inside that entry on purpose (e.g. ~/.gora/repos).
  const home = real(paths.home) ?? resolve(paths.home)
  if (inside(home, resolved) && resolved !== home) {
    const first = relative(home, resolved).split(sep)[0]!
    if (first.startsWith(".")) {
      const hidden = join(home, first)
      if (!roots.some((root) => inside(hidden, root) && inside(root, resolved))) return true
    }
  }
  return false
}

/** `<claude-sessions>/<subChatId>/pasted/…`: long pastes and attachments of a chat, open with chats access. */
function isPastedText(resolved: string, permissions: Pick<DevicePermissions, "areas">): boolean {
  if (permissions.areas.chats === "none") return false
  const sessions = real(getRuntime().host.paths.claudeSessions)
  if (!sessions || !inside(sessions, resolved) || resolved === sessions) return false
  const parts = relative(sessions, resolved).split(sep)
  return parts.length >= 3 && parts[1] === "pasted"
}

function isConfigPath(resolved: string): boolean {
  const segments = resolved.split(sep).filter(Boolean)
  return segments.some((segment) => CONFIG_SEGMENTS.has(segment)) || CONFIG_NAME.some((pattern) => pattern.test(basename(resolved)))
}

/** True when `path` lies inside `scope` and is not sensitive (for a role with `permissions`). */
export function isPathInScope(
  path: string,
  scope: Scope,
  permissions: Pick<DevicePermissions, "areas" | "memberId"> = DEFAULT_PERMISSIONS_FOR_ROOTS,
  options: { write?: boolean } = {},
): boolean {
  const resolved = resolveForScope(path)
  if (!resolved) return false
  // A private project's folder (and its worktrees) is for the owner's devices only, even inside a broader root.
  if (inPrivateProject(resolved)) return false
  // A team member reaches only the projects shared with them: every other project's folder and worktrees are closed.
  if (permissions.memberId && inProjectHiddenFromMember(resolved, permissions.memberId)) return false
  const roots = scopeRoots(scope, permissions)
  if (!roots.some((root) => inside(root, resolved)) && !isPastedText(resolved, permissions)) return false
  // A root itself is never renamed, moved, trashed or rewritten by a restricted device.
  if (options.write && roots.includes(resolved)) return false
  if (isSensitive(resolved, roots)) return false
  if (options.write && isConfigPath(resolved) && permissions.areas.settings !== "full") return false
  return true
}

function refuse(ctx: ScopeContext, scope: DeviceFileScope): never {
  throw deviceRoleForbidden(ctx.deviceRoleValue ?? { preset: "custom" }, "path", "files", scope)
}

/**
 * Refuse (FORBIDDEN, `DEVICE_ROLE_FORBIDDEN` / reason `path`) when the
 * calling device's role does not open `path`. `terminal` checks against the
 * terminal's scope (the file scope, or `projects` when files are off).
 */
export function assertDevicePath(ctx: ScopeContext, path: string, options: DevicePathOptions = {}): void {
  const scope = deviceScopeOf(ctx, options)
  if (!scope) return
  // `.`/`..` are judged before resolving: the disk applies them after following a symlink.
  if (typeof path !== "string" || path.split(/[\\/]+/).some((segment) => segment === "." || segment === "..")) refuse(ctx, scope)
  if (!isPathInScope(path, scope, ctx.devicePermissions, { write: options.write })) refuse(ctx, scope)
}

/**
 * The same for a file-manager drive path (`<rootId>/<relative>`, e.g.
 * `library/Docs/a.txt`): open under `files-and-projects` within the two
 * drive roots; under `projects` only inside a project root.
 */
export function assertDeviceDrivePath(ctx: ScopeContext, drivePath: string, options: { write?: boolean } = {}): void {
  const scope = deviceScopeOf(ctx)
  if (!scope) return
  if (typeof drivePath !== "string" || drivePath.includes("\0")) refuse(ctx, scope)
  const parts = drivePath.split("/").filter((part) => part.length > 0)
  if (parts.some((part) => part === "." || part === "..")) refuse(ctx, scope)
  const absolute = join(filesRootPath(), ...parts)
  if (!isPathInScope(absolute, scope, ctx.devicePermissions, options)) refuse(ctx, scope)
}
