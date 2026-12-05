/**
 * «Телефон»: which APK goes onto the device. Only a regular `.apk` file inside the project (its own folder or the chat's
 * copy), up to 200 MB, with the zip signature; it is copied into the device's inbox so the container never sees the project.
 */
import { constants as fsConstants } from "node:fs"
import { chmod, mkdir, open, readdir, readlink, realpath, rename, rm, stat } from "node:fs/promises"
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path"
import { MOBILE_APK_MAX_BYTES } from "../../../shared/mobile-preview"

const SKIP_DIRS = new Set(["node_modules", ".git", ".gradle", ".idea", ".cache", "Pods", ".venv", "venv", "__pycache__", "intermediates", "tmp", ".next", ".turbo"])
const WALK_LIMIT = 6000
const DEPTH_LIMIT = 9

export interface ApkCandidate {
  /** Relative to the project folder. */
  path: string
  size: number
  modifiedAt: number
}

/** Build outputs of the project, newest first (Gradle's build/outputs/apk, an APK in a release folder, a loose one). */
export async function listApks(root: string, max = 20): Promise<ApkCandidate[]> {
  const realRoot = await realpath(root).catch(() => root)
  const found: ApkCandidate[] = []
  let seen = 0
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > DEPTH_LIMIT || seen > WALK_LIMIT) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (++seen > WALK_LIMIT) return
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(path, depth + 1)
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".apk")) {
        const info = await stat(path).catch(() => null)
        if (info && info.size > 0 && info.size <= MOBILE_APK_MAX_BYTES) found.push({ path: relative(realRoot, path), size: info.size, modifiedAt: Math.round(info.mtimeMs) })
      }
    }
  }
  await walk(realRoot, 0)
  return found.sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, max)
}

export class ApkError extends Error {
  constructor(readonly code: "APK_INVALID" | "APK_NOT_FOUND", message: string) {
    super(message)
  }
}

export interface PreparedApk {
  name: string
  size: number
  /** Where the device container sees it. */
  containerPath: string
}

/** Checks the file (requested path, or the newest build output) and copies it to `<inboxDir>/app.apk`. */
export async function prepareApk(root: string, requested: string | undefined, inboxDir: string): Promise<PreparedApk> {
  const realRoot = await realpath(root).catch(() => resolve(root))
  let candidate: string
  if (requested) {
    candidate = isAbsolute(requested) ? requested : join(realRoot, requested)
  } else {
    const latest = (await listApks(realRoot, 1))[0]
    if (!latest) throw new ApkError("APK_NOT_FOUND", "No APK found in the project")
    candidate = join(realRoot, latest.path)
  }
  let real: string
  try {
    real = await realpath(candidate)
  } catch {
    throw new ApkError("APK_NOT_FOUND", "That APK does not exist")
  }
  const rel = relative(realRoot, real)
  if (rel.startsWith("..") || isAbsolute(rel) || rel.split(sep).some((part) => part === ".git")) throw new ApkError("APK_INVALID", "The APK must be inside the project")
  if (!real.toLowerCase().endsWith(".apk")) throw new ApkError("APK_INVALID", "Only .apk files can be installed")
  // One open, no re-resolution: O_NOFOLLOW refuses a file swapped for a symlink after the checks above; every later check and the
  // copy use this descriptor, so a swap cannot change which bytes arrive in the inbox.
  let handle
  try {
    handle = await open(real, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
  } catch {
    throw new ApkError("APK_INVALID", "The APK must be a regular file inside the project")
  }
  const tmp = join(inboxDir, `.app.apk.${process.pid}.${Date.now()}.tmp`)
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size < 4 || info.size > MOBILE_APK_MAX_BYTES) throw new ApkError("APK_INVALID", "The APK is empty or larger than 200 MB")
    // A parent folder swapped for a link after realpath: the descriptor's real location (Linux) must still be inside the project.
    const fdPath = await readlink(`/proc/self/fd/${handle.fd}`).catch(() => null)
    if (fdPath && fdPath.startsWith("/")) {
      const fdRel = relative(realRoot, fdPath.replace(/ \(deleted\)$/, ""))
      if (fdRel.startsWith("..") || isAbsolute(fdRel)) throw new ApkError("APK_INVALID", "The APK must be inside the project")
    }
    const head = Buffer.alloc(4)
    await handle.read(head, 0, 4, 0)
    if (head.toString("latin1") !== "PK\u0003\u0004") throw new ApkError("APK_INVALID", "The file is not an APK (no zip signature)")
    // Readable by whoever the device container runs as (the project's own build output, not a secret)
    await mkdir(inboxDir, { recursive: true, mode: 0o755 })
    await chmod(inboxDir, 0o755).catch(() => undefined)
    const out = await open(tmp, "wx", 0o644)
    let copied = 0
    try {
      const chunk = Buffer.alloc(256 * 1024)
      for (;;) {
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, copied)
        if (bytesRead === 0) break
        copied += bytesRead
        // The file grew after fstat (or the limit was a lie): stop at the cap.
        if (copied > MOBILE_APK_MAX_BYTES) throw new ApkError("APK_INVALID", "The APK is empty or larger than 200 MB")
        await out.write(chunk, 0, bytesRead)
      }
    } finally {
      await out.close()
    }
    await chmod(tmp, 0o644)
    await rename(tmp, join(inboxDir, "app.apk"))
    return { name: basename(real), size: copied, containerPath: "/state/inbox/app.apk" }
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw error
  } finally {
    await handle.close()
  }
}
