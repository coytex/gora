import { createHash, randomUUID } from "node:crypto"
import { constants, type Stats } from "node:fs"
import * as fs from "node:fs/promises"
import { basename, dirname, join, normalize, relative } from "node:path"
import { MAX_FILE_READ_BYTES, RejectionCode, operationArgsSchemas, type CommandEnvelope } from "../../../../shared/executor-protocol"
import type { ExecutorAuditInput, ExecutorAuditSink } from "../audit"
import type { EffectiveScope } from "../delegation"

export interface FilesCapabilityOptions {
  homeDirectory: string
  userDataDirectory: string
  vaultPolicy: { cacheDirectory: string; privateVolumeMountPoint: string }
  fs?: Pick<typeof fs, "realpath" | "lstat" | "open" | "opendir" | "mkdir" | "rename" | "unlink" | "link">
  trashItem?: (path: string) => Promise<void>
  audit?: { serverId: string; deviceId: string; profileId: string; sink: Pick<ExecutorAuditSink, "record"> }
  onAuditError?: (error: unknown) => void
}

export type FilesErrorCode = RejectionCode.PATH_OUTSIDE_ROOTS | RejectionCode.SCOPE_DENIED |
  "CONFLICT" | "LIMIT_EXCEEDED" | "NOT_FOUND" | "IO_ERROR" | "UNSUPPORTED_FILE_TYPE" | "TRASH_UNAVAILABLE" | "ABORTED"
/** Why a path was refused with PATH_OUTSIDE_ROOTS, only for the mirror\u2019s guarded calls: a link in the path (`noSymlinks`) or the folder it must stay in (`confineTo`). */
export type FilesRefusalReason = "symlink" | "confine"
export type FilesResult = { ok: true; data: Record<string, unknown> } | { ok: false; code: FilesErrorCode; reason?: FilesRefusalReason }
export interface FilesExecutionContext { signal: AbortSignal }
type FilesCommand = Extract<CommandEnvelope, { op: `files.${string}` }>
type WriteArgs = Extract<FilesCommand, { op: "files.write" }>["args"]
type TrashArgs = Extract<FilesCommand, { op: "files.trash" }>["args"]
type FileSystem = NonNullable<FilesCapabilityOptions["fs"]>
interface PathPolicy { home: string; forbidden: string[] }
/** Mirror-only guards of one command (never settable by a model): no link anywhere below the grant root, and a folder the path must stay in. */
interface Guard { noSymlinks: boolean; confineTo?: string }
const NO_GUARD: Guard = { noSymlinks: false }
interface ResolvedPath {
  guard: Guard
  original: string
  path: string
  root: string
  parent: Stats
  stats?: Stats
}
class FilesFailure extends Error {
  constructor(readonly code: FilesErrorCode, readonly reason?: FilesRefusalReason) { super(code) }
}
const fail = (code: FilesErrorCode, reason?: FilesRefusalReason): never => { throw new FilesFailure(code, reason) }
const checkCancellation = (signal?: AbortSignal): void => { if (signal?.aborted) fail("ABORTED") }
const outside = (): never => fail(RejectionCode.PATH_OUTSIDE_ROOTS)
const MAX_LIST_ENTRIES = 1000
const NOFOLLOW = constants.O_NOFOLLOW | constants.O_NONBLOCK
const inside = (path: string, root: string): boolean => path === root || path.startsWith(root === "/" ? "/" : `${root}/`)
const darwin = process.platform === "darwin"
/** APFS ignores letter case and Unicode normalisation (NFC/NFD) in names: on a Mac names are compared the way the volume does. */
const fold = (value: string): string => darwin ? value.normalize("NFD").toLowerCase() : value
/** Conservative everywhere: used only to exclude private places, where a false match is safe. */
const looseFold = (value: string): string => value.normalize("NFD").toLowerCase()
const components = (path: string): string[] => path.split("/").filter(Boolean)
/** The names of `path` below `root`, compared name by name as the volume does; null when `path` is not below `root`. */
const below = (root: string, path: string): string[] | null => {
  const base = components(root), full = components(path)
  if (full.length < base.length || base.some((part, index) => fold(part) !== fold(full[index] as string))) return null
  return full.slice(base.length)
}
const insideFolded = (path: string, root: string): boolean => darwin ? below(root, path) !== null : inside(path, root)
/**
 * Permission bits an explicit `mode` may set: never setuid/setgid/sticky, never group/other write. The executable bits are kept for
 * a files.rw command too (the mirror makes the owner\u2019s scripts runnable again), except where a runnable file starts by itself:
 * hook, launch and PATH folders. A computer.full command is not limited that way.
 */
const MODE_NO_EXEC = 0o644
const MODE_EXEC = 0o755
const EXEC_SENSITIVE_NAMES = new Set([".git", ".husky", ".githooks", "hooks", "bin", "sbin", "library", ".local", ".config", ".zsh", ".oh-my-zsh", ".nvm", ".cargo", ".npm-global", "launchagents", "launchdaemons"])
const execAllowedAt = (path: string): boolean => !components(path).some(part => EXEC_SENSITIVE_NAMES.has(part.normalize("NFD").toLowerCase()))
/** Hard links are not supported here (exFAT/FAT, some SMB/NFS shares): the create falls back to an exclusive open. */
const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"])
const MAX_TEMP_SCAN = 20000
const validPath = (value: unknown): value is string => typeof value === "string" && value.startsWith("/") &&
  value.length <= 4096 && !value.includes("\0") && !value.split("/").some(part => part === "." || part === "..")
const sameIdentity = (a: Stats, b: Stats): boolean => a.dev === b.dev && a.ino === b.ino
const sameVersion = (a: Stats, b: Stats): boolean => sameIdentity(a, b) && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
const fileType = (stats: Stats): string => stats.isDirectory() ? "directory" : stats.isFile() ? "file" : "other"
const auditId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/.test(value)

/**
 * Runs only already-admitted typed file commands. Config and dependencies are
 * local authority, never command arguments. Node has no openat/renameat API:
 * descriptor checks and repeated realpaths narrow, but cannot eliminate, a
 * malicious concurrent rename of an ancestor between a check and a path syscall.
 */
export class FilesCapability {
  readonly #options: FilesCapabilityOptions
  readonly #fs: FileSystem

  constructor(options: FilesCapabilityOptions) {
    this.#options = {
      ...options,
      ...(options.vaultPolicy ? { vaultPolicy: { ...options.vaultPolicy } } : {}),
      ...(options.audit ? { audit: { ...options.audit } } : {}),
    }
    this.#fs = options.fs ?? fs
  }

  async execute(command: CommandEnvelope, scope: EffectiveScope, context?: FilesExecutionContext): Promise<FilesResult> {
    const signal = context?.signal
    let pathSummary: string | undefined
    let result: FilesResult
    try {
      checkCancellation(signal)
      if (!command?.op?.startsWith("files.") || !["files.rw", "computer.full"].includes(command.scope) || !scope.scopes.includes(command.scope)) fail(RejectionCode.SCOPE_DENIED)
      const schema = operationArgsSchemas[command.op]
      if (!schema) fail(RejectionCode.SCOPE_DENIED)
      const paths = command.op === "files.move" ? [command.args.from, command.args.to] : [(command.args as { path?: unknown }).path]
      if (paths.some(path => !validPath(path))) outside()
      if (command.op === "files.write" && typeof command.args.content === "string" && command.args.content.length > Math.ceil(MAX_FILE_READ_BYTES * 4 / 3)) fail("LIMIT_EXCEEDED")
      // Strict parsing also excludes xattr/quarantine removal and other arbitrary filesystem options even if a dispatcher violates
      // admission. The only permission control is write's `mode`, masked in #write (no special or group/other write bits; executable
      // bits only for computer.full).
      const parsed = schema.safeParse(command.args)
      if (!parsed.success) fail(RejectionCode.SCOPE_DENIED)
      const checked = { ...command, args: parsed.data } as FilesCommand
      const write = !["files.list", "files.stat", "files.read"].includes(checked.op)
      const guardArgs = checked.args as { noSymlinks?: boolean; confineTo?: string }
      const guard: Guard = { noSymlinks: guardArgs.noSymlinks === true, ...(guardArgs.confineTo !== undefined ? { confineTo: guardArgs.confineTo } : {}) }
      const target = await this.#resolve(paths[0] as string, scope, write, ["files.write", "files.mkdir"].includes(checked.op), guard)
      checkCancellation(signal)
      const summary = relative(target.root, target.path) || "."
      if (summary.length <= 200 && !/[\x00-\x1f\x7f\\]/.test(summary)) pathSummary = summary
      let data: Record<string, unknown>
      switch (checked.op) {
        case "files.list": data = await this.#list(target, scope, signal); break
        case "files.stat": data = await this.#stat(target, scope, signal); break
        case "files.read": data = await this.#read(target, scope, checked.args.offset, checked.args.length, signal); break
        case "files.write": data = await this.#write(target, scope, checked.args, command.scope, signal); break
        case "files.mkdir":
          if (target.stats) fail("CONFLICT")
          await this.#recheck(target, scope, true, true, false, signal)
          checkCancellation(signal)
          await this.#fs.mkdir(target.path, { mode: 0o700 })
          data = { created: true }
          break
        case "files.move": {
          const destination = await this.#resolve(checked.args.to, scope, true, true, guard)
          checkCancellation(signal)
          if (destination.stats) fail("CONFLICT")
          await this.#protectAncestor(target)
          await this.#recheck(target, scope, true, false, false, signal)
          await this.#recheck(destination, scope, true, true, false, signal)
          checkCancellation(signal)
          await this.#fs.rename(target.path, destination.path)
          data = { moved: true }
          break
        }
        case "files.trash": {
          const trashItem = this.#options.trashItem
          if (!trashItem) throw new FilesFailure("TRASH_UNAVAILABLE")
          await this.#protectAncestor(target)
          await this.#recheck(target, scope, true, false, false, signal)
          // Guarded trash: only a regular file that still has exactly this content; the version (inode, size, mtime, ctime) is
          // checked again right before the move, so a save in between is a CONFLICT and nothing is trashed.
          if (checked.args.ifMatchSha256 !== undefined) await this.#trashGuard(target, scope, checked.args, signal)
          checkCancellation(signal)
          await trashItem(target.path)
          data = { trashed: true }
          break
        }
      }
      checkCancellation(signal)
      result = { ok: true, data }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      result = { ok: false, code: error instanceof FilesFailure ? error.code :
        code === "ELOOP" || code === "ENOTDIR" ? RejectionCode.PATH_OUTSIDE_ROOTS :
          code === "ENOENT" ? "NOT_FOUND" : code === "EEXIST" ? "CONFLICT" : "IO_ERROR",
        ...(error instanceof FilesFailure && error.reason ? { reason: error.reason } : {}) }
    }
    this.#audit(command, result, pathSummary)
    return result
  }

  async #policy(): Promise<PathPolicy> {
    const { homeDirectory, userDataDirectory, vaultPolicy } = this.#options
    const configured = [homeDirectory, userDataDirectory, vaultPolicy?.cacheDirectory, vaultPolicy?.privateVolumeMountPoint]
    if (configured.some(path => !validPath(path) || normalize(path) === "/")) outside()
    const forbidden = [
      join(homeDirectory, ".ssh"), join(homeDirectory, ".gnupg"),
      join(homeDirectory, "Library/Keychains"), join(homeDirectory, "Library/LaunchAgents"), join(homeDirectory, "Library/LaunchDaemons"),
      "/Library/LaunchAgents", "/Library/LaunchDaemons", userDataDirectory,
      vaultPolicy.cacheDirectory, vaultPolicy.privateVolumeMountPoint,
    ].map(path => normalize(path))
    // Resolve the exclusions too: a grant rooted at a public alias of a private
    // directory is still private. Missing future mount/cache directories remain
    // excluded through their nearest existing ancestor.
    const canonical = await Promise.all(forbidden.map(path => this.#canonicalFuture(path)))
    return { home: await this.#fs.realpath(homeDirectory), forbidden: [...forbidden, ...canonical] }
  }

  async #canonicalFuture(path: string): Promise<string> {
    try { return await this.#fs.realpath(path) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      const parent = dirname(path)
      if (parent === path) throw error
      return join(await this.#canonicalFuture(parent), basename(path))
    }
  }

  #forbidden(path: string, policy: PathPolicy): boolean {
    // Conservatively cover case-insensitive and normalisation-insensitive APFS aliases as well.
    const loose = looseFold(path)
    return policy.forbidden.some(root => inside(loose, looseFold(root)))
  }

  /**
   * The real folder `confineTo` names, when it is itself inside this grant root (and not private); null otherwise. With `noSymlinks` it
   * must also be reached without a link (the real folder equals the lexical one under the real root).
   */
  async #confineReal(confineTo: string, lexicalRoot: string, root: string, policy: PathPolicy, noSymlinks: boolean): Promise<string | null> {
    if (!validPath(confineTo)) return null
    const lexical = normalize(confineTo)
    if (this.#forbidden(lexical, policy)) return null
    let real: string
    try { real = await this.#fs.realpath(lexical) } catch { return null }
    if (this.#forbidden(real, policy) || !insideFolded(real, root)) return null
    if (noSymlinks) {
      const rest = below(lexicalRoot, lexical)
      if (!rest) return null
      const expected = join(root, ...rest)
      if (real !== expected && fold(real) !== fold(expected)) return null
    }
    try { if (!(await this.#fs.lstat(real)).isDirectory()) return null } catch { return null }
    return real
  }

  async #resolve(original: string, scope: EffectiveScope, write: boolean, allowMissing: boolean, guard: Guard = NO_GUARD): Promise<ResolvedPath> {
    if (!validPath(original)) outside()
    const path = normalize(original)
    const policy = await this.#policy()
    if (this.#forbidden(path, policy)) outside()
    const candidates = scope.fileRoots?.filter(root => validPath(root.path) && insideFolded(path, normalize(root.path)) && (!write || root.mode === "rw")) ?? []
    if (!candidates.length) outside()
    let canonical: string
    try { canonical = await this.#fs.realpath(path) } catch (error) {
      if (!allowMissing || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      canonical = join(await this.#fs.realpath(dirname(path)), basename(path))
    }
    if (this.#forbidden(canonical, policy)) outside()
    let rootPath: string | undefined
    let rootMode: string | undefined
    let refusal: FilesRefusalReason | undefined
    for (const candidate of candidates) {
      const lexical = normalize(candidate.path)
      const allowedLocation = (value: string, home: string) => insideFolded(value, home) || /^\/Volumes\/[^/]+(?:\/|$)/.test(value)
      if (!allowedLocation(lexical, normalize(this.#options.homeDirectory)) || this.#forbidden(lexical, policy)) continue
      const root = await this.#fs.realpath(lexical)
      if (!allowedLocation(root, policy.home) || this.#forbidden(root, policy)) continue
      if (guard.noSymlinks) {
        // Strict mode: no link anywhere between the grant root and the path (the final name included): the real path must be exactly
        // the lexical one under the real root. On a Mac names are compared as the volume does (case, NFC/NFD): a real link still differs.
        const rest = below(lexical, path)
        if (!rest) continue
        const expected = join(root, ...rest)
        if (canonical !== expected && fold(canonical) !== fold(expected)) { refusal ??= "symlink"; continue }
      }
      // Ordinary mode follows links, but only while the real location stays inside the grant root
      if (!insideFolded(canonical, root)) continue
      if (guard.confineTo !== undefined) {
        const confine = await this.#confineReal(guard.confineTo, lexical, root, policy, guard.noSymlinks)
        if (confine === null || !insideFolded(canonical, confine)) { refusal ??= "confine"; continue }
      }
      const stats = await this.#fs.lstat(root)
      if (stats.isDirectory() && !stats.isSymbolicLink()) { rootPath = root; rootMode = candidate.mode; break }
    }
    if (!rootPath) return fail(RejectionCode.PATH_OUTSIDE_ROOTS, refusal)
    // `canonical` is already resolved, so these only trip on a swap that happens right now (a link put in place after the realpath)
    const parent = await this.#fs.lstat(dirname(canonical))
    if (!parent.isDirectory() || parent.isSymbolicLink()) outside()
    let stats: Stats | undefined
    try { stats = await this.#fs.lstat(canonical) } catch (error) {
      if (!allowMissing || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    // A dangling link at the final name (realpath said «missing») is refused: a write would follow it
    if (stats?.isSymbolicLink()) outside()
    if (stats && !stats.isFile() && !stats.isDirectory()) fail("UNSUPPORTED_FILE_TYPE")
    // A hard link has no canonical source path, so its provenance cannot be
    // confined with realpath. Fail closed rather than expose a private inode.
    if (stats?.isFile() && stats.nlink > 1 && rootMode === "rw") stats = await this.#healStagedLink(canonical, stats)
    if (stats?.isFile() && stats.nlink > 1) outside()
    return { guard, original, path: canonical, root: rootPath, parent, stats }
  }

  async #recheck(target: ResolvedPath, scope: EffectiveScope, write: boolean, allowMissing: boolean, version = false, signal?: AbortSignal): Promise<void> {
    checkCancellation(signal)
    const current = await this.#resolve(target.original, scope, write, allowMissing, target.guard)
    checkCancellation(signal)
    if (current.path !== target.path || current.root !== target.root || !sameIdentity(current.parent, target.parent)) outside()
    if (Boolean(current.stats) !== Boolean(target.stats) || (target.stats && current.stats && !(version ? sameVersion : sameIdentity)(target.stats, current.stats))) fail(write ? "CONFLICT" : RejectionCode.PATH_OUTSIDE_ROOTS)
  }

  async #openChecked(target: ResolvedPath, scope: EffectiveScope, flags: number, write = false, signal?: AbortSignal): Promise<fs.FileHandle> {
    await this.#recheck(target, scope, write, false, false, signal)
    checkCancellation(signal)
    const handle = await this.#fs.open(target.path, flags | NOFOLLOW)
    try {
      checkCancellation(signal)
      const stats = await handle.stat()
      checkCancellation(signal)
      if (!target.stats || !sameIdentity(stats, target.stats) || (!stats.isFile() && !stats.isDirectory()) || (stats.isFile() && stats.nlink > 1)) outside()
      await this.#recheck(target, scope, write, false, false, signal)
      return handle
    } catch (error) { await handle.close(); throw error }
  }

  async #stat(target: ResolvedPath, scope: EffectiveScope, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const handle = await this.#openChecked(target, scope, constants.O_RDONLY, false, signal)
    try {
      checkCancellation(signal)
      const stats = await handle.stat()
      checkCancellation(signal)
      return { type: fileType(stats), size: stats.size, mtimeMs: stats.mtimeMs }
    } finally { await handle.close() }
  }

  async #list(target: ResolvedPath, scope: EffectiveScope, signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (!target.stats?.isDirectory()) fail("UNSUPPORTED_FILE_TYPE")
    const handle = await this.#openChecked(target, scope, constants.O_RDONLY | constants.O_DIRECTORY, false, signal)
    try {
      checkCancellation(signal)
      const directory = await this.#fs.opendir(target.path)
      try {
        await this.#recheck(target, scope, false, false, false, signal)
        const entries: { name: string; type: string }[] = []
        let truncated = false
        while (true) {
          checkCancellation(signal)
          const entry = await directory.read()
          checkCancellation(signal)
          if (!entry) break
          if (entries.length === MAX_LIST_ENTRIES) { truncated = true; break }
          entries.push({ name: entry.name, type: entry.isDirectory() ? "directory" : entry.isFile() ? "file" : entry.isSymbolicLink() ? "symlink" : "other" })
        }
        await this.#recheck(target, scope, false, false, false, signal)
        return { entries: entries.sort((a, b) => a.name.localeCompare(b.name)), truncated }
      } finally { await directory.close() }
    } finally { await handle.close() }
  }

  async #read(target: ResolvedPath, scope: EffectiveScope, offset: number, length: number, signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (!target.stats?.isFile()) fail("UNSUPPORTED_FILE_TYPE")
    const handle = await this.#openChecked(target, scope, constants.O_RDONLY, false, signal)
    try {
      checkCancellation(signal)
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buffer, 0, length, offset)
      await this.#recheck(target, scope, false, false, false, signal)
      return { content: buffer.subarray(0, bytesRead).toString("base64url"), bytesRead }
    } finally { await handle.close() }
  }

  async #conditions(handle: fs.FileHandle, args: { ifMatchSha256?: string; ifMatchMtimeMs?: number }, signal?: AbortSignal): Promise<void> {
    checkCancellation(signal)
    const before = await handle.stat()
    checkCancellation(signal)
    if (!before.isFile()) fail("UNSUPPORTED_FILE_TYPE")
    if (args.ifMatchMtimeMs !== undefined && before.mtimeMs !== args.ifMatchMtimeMs) fail("CONFLICT")
    if (args.ifMatchSha256 !== undefined) {
      if (before.size > MAX_FILE_READ_BYTES) fail("LIMIT_EXCEEDED")
      const hash = createHash("sha256")
      const chunk = Buffer.alloc(Math.min(before.size, 64 * 1024))
      let offset = 0
      while (offset < before.size) {
        checkCancellation(signal)
        const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, before.size - offset), offset)
        checkCancellation(signal)
        if (!bytesRead) fail("CONFLICT")
        hash.update(chunk.subarray(0, bytesRead))
        offset += bytesRead
      }
      const digest = hash.digest()
      const expected = /^[a-fA-F0-9]{64}$/.test(args.ifMatchSha256) ? Buffer.from(args.ifMatchSha256, "hex") : Buffer.from(args.ifMatchSha256, "base64url")
      if (!digest.equals(expected)) fail("CONFLICT")
    }
    if (!sameVersion(before, await handle.stat())) fail("CONFLICT")
    checkCancellation(signal)
  }

  /**
   * A create that was cut between link and unlink leaves the new file with a second name (`.gora-write-<uuid>.tmp` next to it).
   * Only when the file has exactly two names, both in this directory, and the second is such a staging name, that name is removed
   * (the inode then has no name anywhere else, so nothing private can be exposed by it).
   */
  async #healStagedLink(path: string, stats: Stats): Promise<Stats> {
    if (stats.nlink !== 2) return stats
    try {
      const directoryPath = dirname(path)
      const names: string[] = []
      const directory = await this.#fs.opendir(directoryPath)
      try {
        for (let seen = 0; seen < MAX_TEMP_SCAN; seen++) {
          const entry = await directory.read()
          if (!entry) break
          if (entry.name !== basename(path) && /^\.gora-write-[0-9a-f-]{36}\.tmp$/.test(entry.name)) names.push(entry.name)
        }
      } finally { await directory.close() }
      const twins: string[] = []
      for (const name of names) {
        const candidate = await this.#fs.lstat(join(directoryPath, name))
        if (candidate.isFile() && sameIdentity(candidate, stats)) twins.push(name)
      }
      if (twins.length !== 1) return stats
      await this.#fs.unlink(join(directoryPath, twins[0] as string))
      return await this.#fs.lstat(path)
    } catch { return stats }
  }

  async #write(target: ResolvedPath, scope: EffectiveScope, args: WriteArgs, commandScope: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    checkCancellation(signal)
    // Bound before decoding so attacker-controlled content cannot allocate an
    // unbounded Buffer. Shared schema already enforces canonical base64url.
    if (args.content.length > Math.ceil(MAX_FILE_READ_BYTES * 4 / 3)) fail("LIMIT_EXCEEDED")
    const content = Buffer.from(args.content, "base64url")
    if (content.length > MAX_FILE_READ_BYTES) fail("LIMIT_EXCEEDED")
    if (target.stats && !target.stats.isFile()) fail("UNSUPPORTED_FILE_TYPE")
    if (!target.stats && (args.ifMatchSha256 !== undefined || args.ifMatchMtimeMs !== undefined)) fail("CONFLICT")
    // createOnly: the write must create the file. A file that exists now (or appears before the exclusive open below) is a conflict, never truncated.
    if (args.createOnly && target.stats) fail("CONFLICT")
    // A new file is created with the requested mode (default 0600); an atomic replace keeps the mode the file has unless one is requested
    // An explicit mode never carries setuid/setgid/sticky or group/other write, and no executable bit where a runnable file starts by
    // itself (git hooks, bin folders, launch agents) unless the command is computer.full. Without one, a replaced file keeps its bits.
    const mode = args.mode !== undefined ? args.mode & (commandScope === "computer.full" || execAllowedAt(target.path) ? MODE_EXEC : MODE_NO_EXEC) :
      target.stats ? target.stats.mode & 0o777 : 0o600
    const existing = target.stats ? await this.#openChecked(target, scope, args.atomic ? constants.O_RDONLY : constants.O_RDWR, true, signal) : undefined
    try {
      if (existing) await this.#conditions(existing, args, signal)
      if (!args.atomic) {
        await this.#recheck(target, scope, true, true, true, signal)
        checkCancellation(signal)
        const handle = existing ?? await this.#fs.open(target.path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, mode)
        try {
          checkCancellation(signal)
          if (!existing) await handle.chmod(mode)
          if (existing) await handle.truncate(0)
          checkCancellation(signal)
          await handle.writeFile(content)
          checkCancellation(signal)
          await handle.sync()
        } finally { if (!existing) await handle.close() }
      } else {
        const temporaryPath = join(dirname(target.path), `.gora-write-${randomUUID()}.tmp`)
        await this.#recheck(target, scope, true, true, true, signal)
        checkCancellation(signal)
        const temporary = await this.#fs.open(temporaryPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o600)
        let temporaryStats: Stats | undefined
        try {
          // Obtain the staged inode even if open raced cancellation, so the
          // finally block can safely unlink only our own temporary file.
          temporaryStats = await temporary.stat()
          checkCancellation(signal)
          // The staged file takes the final mode (rename would otherwise leave every replaced file 0600, the executable bit gone)
          await temporary.chmod(mode)
          await temporary.writeFile(content)
          checkCancellation(signal)
          await temporary.sync()
          checkCancellation(signal)
          const writtenStats = await temporary.stat()
          checkCancellation(signal)
          if (existing) await this.#conditions(existing, args, signal)
          // Hashing is asynchronous: do the final realpath/version check after
          // it, then ensure rename will commit our staged inode, not a swap.
          await this.#recheck(target, scope, true, true, true, signal)
          const namedTemporary = await this.#fs.lstat(temporaryPath)
          checkCancellation(signal)
          if (!namedTemporary.isFile() || namedTemporary.nlink !== 1 || !sameVersion(namedTemporary, writtenStats)) outside()
          // createOnly: link() fails with EEXIST where anything exists, so the file appears whole or not at all and never replaces one
          if (args.createOnly) {
            const linked = await this.#fs.link(temporaryPath, target.path).then(() => true, (error: NodeJS.ErrnoException) => {
              if (!NO_HARD_LINKS.has(String(error?.code))) throw error
              return false
            })
            // The staging name goes right away (twice if needed): a file left with two names is refused by every later access
            if (linked) for (let attempt = 0; attempt < 2; attempt++) { try { await this.#fs.unlink(temporaryPath); break } catch { /* retry once, then the finally block */ } }
            else await this.#createExclusive(target, scope, content, mode, signal)
          } else await this.#fs.rename(temporaryPath, target.path)
        } finally {
          await temporary.close()
          if (temporaryStats) await this.#cleanupTemporary(temporaryPath, temporaryStats, target.parent)
        }
      }
      // Cancellation cannot undo an OS operation already submitted (including
      // a direct write). The channel reports UNKNOWN_OUTCOME for that race.
      checkCancellation(signal)
      return { bytesWritten: content.length, sha256: createHash("sha256").update(content).digest("hex") }
    } finally { if (existing) await existing.close() }
  }

  /** No hard links on this volume: create the file with an exclusive open. Not whole-or-nothing, so a failed write removes its partial file. */
  async #createExclusive(target: ResolvedPath, scope: EffectiveScope, content: Buffer, mode: number, signal?: AbortSignal): Promise<void> {
    await this.#recheck(target, scope, true, true, true, signal)
    checkCancellation(signal)
    const handle = await this.#fs.open(target.path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, mode)
    let created: Stats | undefined
    let done = false
    try {
      created = await handle.stat()
      checkCancellation(signal)
      await handle.chmod(mode)
      await handle.writeFile(content)
      checkCancellation(signal)
      await handle.sync()
      done = true
    } finally {
      await handle.close()
      if (!done && created) await this.#cleanupTemporary(target.path, created, target.parent)
    }
  }

  async #trashGuard(target: ResolvedPath, scope: EffectiveScope, args: TrashArgs, signal?: AbortSignal): Promise<void> {
    if (!target.stats?.isFile()) fail("UNSUPPORTED_FILE_TYPE")
    const handle = await this.#openChecked(target, scope, constants.O_RDONLY, true, signal)
    try { await this.#conditions(handle, { ifMatchSha256: args.ifMatchSha256 }, signal) } finally { await handle.close() }
    await this.#recheck(target, scope, true, false, true, signal)
  }

  async #cleanupTemporary(path: string, stats: Stats, parent: Stats): Promise<void> {
    try {
      // Never follow a swapped parent during cleanup or recursively delete.
      if (await this.#fs.realpath(dirname(path)) !== dirname(path) || !sameIdentity(await this.#fs.lstat(dirname(path)), parent)) return
      if (sameIdentity(await this.#fs.lstat(path), stats)) await this.#fs.unlink(path)
    } catch { /* A renamed parent may leave an inert 0600 temp for local cleanup. */ }
  }

  async #protectAncestor(target: ResolvedPath): Promise<void> {
    if (!target.stats?.isDirectory()) return
    const policy = await this.#policy()
    if (policy.forbidden.some(path => inside(looseFold(path), looseFold(target.path)) || inside(looseFold(path), looseFold(normalize(target.original))))) outside()
  }

  #audit(command: CommandEnvelope, result: FilesResult, pathSummary?: string): void {
    const config = this.#options.audit
    if (!config) return
    const input: ExecutorAuditInput = {
      event: result.ok ? "cmd.completed" : result.code === "ABORTED" ? "cmd.cancelled" : "cmd.failed", outcome: result.ok ? "success" : result.code === "ABORTED" ? "cancelled" : "error",
      serverId: auditId(config.serverId) ? config.serverId : "unknown", deviceId: auditId(config.deviceId) ? config.deviceId : "unknown", profileId: auditId(config.profileId) ? config.profileId : "unknown",
    }
    for (const key of ["commandId", "grantId", "delegationId", "taskId", "runId"] as const) if (auditId(command?.[key])) input[key] = command[key]
    if (command?.op?.startsWith("files.") && command.op in operationArgsSchemas) input.commandClass = command.op
    if (command?.scope === "files.rw" || command?.scope === "computer.full") input.scope = command.scope
    if (Array.isArray(command?.agentPath) && command.agentPath.length <= 8 && command.agentPath.every(auditId)) input.agentPath = [...command.agentPath]
    if (pathSummary !== undefined) input.pathSummary = pathSummary
    const failed = (error: unknown) => { try { this.#options.onAuditError?.(error) } catch { /* Observer only. */ } }
    try { void config.sink.record(input).catch(failed) } catch (error) { failed(error) }
  }
}
