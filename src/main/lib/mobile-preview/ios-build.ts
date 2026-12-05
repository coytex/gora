/**
 * Finding and packing an iOS Simulator build of the project for the Mac: a built `.app` folder (or a `.zip` of one) inside the project,
 * walked and read without following links, zipped with file modes kept (the executable bit matters) and capped at 300 MB.
 */
import { createReadStream, createWriteStream } from "node:fs"
import { randomBytes } from "node:crypto"
import { lstat, mkdtemp, open, readdir, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join, relative, resolve, sep } from "node:path"
import { pipeline } from "node:stream/promises"
import JSZip from "jszip"
import { IOS_BUILD_MAX_BYTES, IOS_UPLOAD_PIECE_BYTES } from "../../../shared/executor-protocol"

export class IosBuildError extends Error {
  constructor(readonly code: "BUILD_INVALID" | "BUILD_NOT_FOUND", message: string) { super(message) }
}

export interface IosBuild { path: string; rel: string; kind: "app" | "zip" }

const SKIP_DIRS = new Set(["node_modules", ".git", "Pods", ".gradle", ".idea", ".next", "vendor", ".expo", "__MACOSX"])
const UNPACKED_MAX_BYTES = 600 * 1024 ** 2
const WALK_LIMIT = 40_000

/** Newest `.app` under the project whose path says iphonesimulator (xcodebuild, Expo and Flutter all build into such a folder). */
export async function findIosBuild(root: string, wanted?: string): Promise<IosBuild> {
  const base = await realpath(root)
  if (wanted) {
    const abs = resolve(base, wanted)
    const real = await realpath(abs).catch(() => null)
    if (!real) throw new IosBuildError("BUILD_NOT_FOUND", `No such file in the project: ${wanted}`)
    if (real !== base && !real.startsWith(base + sep)) throw new IosBuildError("BUILD_INVALID", "The build must be inside this project.")
    const info = await lstat(abs)
    if (info.isSymbolicLink()) throw new IosBuildError("BUILD_INVALID", "A link is not accepted as a build.")
    if (info.isDirectory() && abs.endsWith(".app")) return { path: real, rel: relative(base, real), kind: "app" }
    if (info.isFile() && abs.endsWith(".zip")) return { path: real, rel: relative(base, real), kind: "zip" }
    throw new IosBuildError("BUILD_INVALID", "Give a built .app folder or a .zip of it.")
  }
  const found = await walkIosApps(base)
  const newest = found[0]
  if (!newest) throw new IosBuildError("BUILD_NOT_FOUND", "No iOS Simulator build (.app) was found in this project.")
  return { path: newest.path, rel: relative(base, newest.path), kind: "app" }
}

/** Every simulator `.app` under the folder, newest first (bounded walk, links never followed). */
export async function walkIosApps(base: string): Promise<{ path: string; mtime: number }[]> {
  const found: { path: string; mtime: number }[] = []
  let seen = 0
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 9 || seen > WALK_LIMIT) return
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (++seen > WALK_LIMIT) return
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      const abs = join(dir, entry.name)
      if (entry.name.endsWith(".app")) {
        if (/iphonesimulator/i.test(abs)) found.push({ path: abs, mtime: (await lstat(abs)).mtimeMs })
        continue
      }
      if (!SKIP_DIRS.has(entry.name)) await walk(abs, depth + 1)
    }
  }
  await walk(base, 0)
  return found.sort((a, b) => b.mtime - a.mtime)
}

/** The builds the panel's install menu offers: the newest few, with paths relative to the project. */
export async function listIosBuilds(root: string): Promise<{ path: string; modifiedAt: number }[]> {
  const base = await realpath(root)
  return (await walkIosApps(base)).slice(0, 8).map((entry) => ({ path: relative(base, entry.path), modifiedAt: Math.round(entry.mtime) }))
}

/** Zips an `.app` folder (top folder kept) into `out`; returns the zip's size. Links and special files are skipped, never followed. */
export async function packIosApp(appPath: string, out: string): Promise<number> {
  const zip = new JSZip()
  const top = basename(appPath)
  let total = 0, count = 0
  const add = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name), name = `${prefix}/${entry.name}`
      if (entry.isDirectory()) { zip.file(`${name}/`, "", { dir: true, unixPermissions: 0o755 }); await add(abs, name) }
      else if (entry.isFile()) {
        const info = await lstat(abs)
        total += info.size
        if (total > UNPACKED_MAX_BYTES || ++count > WALK_LIMIT) throw new IosBuildError("BUILD_INVALID", "The app is larger than 600 MB unpacked.")
        zip.file(name, createReadStream(abs), { unixPermissions: info.mode & 0o777 })
      }
    }
  }
  await add(appPath, top)
  await pipeline(zip.generateNodeStream({ type: "nodebuffer", streamFiles: true, compression: "DEFLATE", compressionOptions: { level: 3 }, platform: "UNIX" }), createWriteStream(out, { mode: 0o600 }))
  const size = (await lstat(out)).size
  if (size > IOS_BUILD_MAX_BYTES) throw new IosBuildError("BUILD_INVALID", "The zipped app is larger than 300 MB.")
  return size
}

export interface IosPackStoreOptions { dir?: string; now?(): number; ttlMs?: number }

/**
 * The panel's way to get a project's build to the Mac: `pack` zips it into a temp file for this project, `piece` hands it out in
 * pieces (4 MB) and deletes the file after the last one or after ten minutes. A token belongs to the project that asked for it.
 */
export function createIosPackStore(options: IosPackStoreOptions = {}) {
  const now = options.now ?? Date.now
  const ttl = options.ttlMs ?? 10 * 60_000
  const entries = new Map<string, { key: string; dir: string; file: string; size: number; expires: number }>()
  const drop = async (token: string) => { const e = entries.get(token); entries.delete(token); if (e) await rm(e.dir, { recursive: true, force: true }).catch(() => undefined) }
  const sweep = async () => { for (const [token, e] of entries) if (e.expires < now()) await drop(token) }
  return {
    async pack(key: string, root: string, wanted?: string): Promise<{ token: string; size: number; build: string; name: string; pieces: number }> {
      await sweep()
      if (entries.size >= 4) throw new IosBuildError("BUILD_INVALID", "Too many builds are being sent; try again in a moment.")
      const build = await findIosBuild(root, wanted)
      const dir = await mkdtemp(join(options.dir ?? tmpdir(), "gora-ios-pack-"))
      try {
        let file = build.path
        if (build.kind === "app") { file = join(dir, "app.zip"); await packIosApp(build.path, file) }
        else if ((await lstat(file)).size > IOS_BUILD_MAX_BYTES) throw new IosBuildError("BUILD_INVALID", "The zip is larger than 300 MB.")
        const token = randomBytes(16).toString("hex")
        const size = (await lstat(file)).size
        // A .zip the project already has is read in place, so the directory only holds what we made.
        entries.set(token, { key, dir, file, size, expires: now() + ttl })
        return { token, size, build: build.rel, name: `gora-${randomBytes(8).toString("hex")}.zip`, pieces: Math.max(1, Math.ceil(size / IOS_UPLOAD_PIECE_BYTES)) }
      } catch (error) {
        await rm(dir, { recursive: true, force: true }).catch(() => undefined)
        throw error
      }
    },
    async piece(key: string, token: string, index: number): Promise<{ content: string; done: boolean; offset: number }> {
      const entry = entries.get(token)
      if (!entry || entry.key !== key || entry.expires < now()) { await drop(token); throw new IosBuildError("BUILD_NOT_FOUND", "That build is no longer available; install again.") }
      const offset = index * IOS_UPLOAD_PIECE_BYTES
      if (!Number.isInteger(index) || index < 0 || offset > Math.max(0, entry.size - 1)) throw new IosBuildError("BUILD_INVALID", "No such piece.")
      const handle = await open(entry.file, "r")
      try {
        const buffer = Buffer.alloc(Math.min(IOS_UPLOAD_PIECE_BYTES, entry.size - offset))
        await handle.read(buffer, 0, buffer.length, offset)
        const done = offset + buffer.length >= entry.size
        if (done) await drop(token)
        return { content: buffer.toString("base64url"), done, offset }
      } finally { await handle.close() }
    },
    active: () => entries.size,
  }
}
