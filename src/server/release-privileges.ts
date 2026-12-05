/**
 * The release CLI is usually started as root (the signing key is root-only) but the release store lives in the
 * server's profile, which the unprivileged server user can write. Root walking a directory that user controls is a
 * confused-deputy hole (a planted symlink makes root create or chown things anywhere), so before the CLI touches the
 * store it reads what only root can read (the key, the artifact) and then becomes the store's owner for good.
 * After that nothing the store contains can make the CLI do more than that user could already do.
 */
import { closeSync, constants, fchownSync, fstatSync, lstatSync, mkdirSync, openSync, statSync } from "node:fs"
import { dirname } from "node:path"
import { PublishError } from "../main/lib/updates/store"

export interface ProcessIdentity {
  getuid: () => number
  setgroups: (groups: number[]) => void
  setgid: (gid: number) => void
  setuid: (uid: number) => void
}

function realIdentity(): ProcessIdentity | null {
  const p = process
  if (typeof p.getuid !== "function" || typeof p.setuid !== "function" || typeof p.setgid !== "function" || typeof p.setgroups !== "function") return null
  return { getuid: () => p.getuid!(), setgroups: (g) => p.setgroups!(g), setgid: (g) => p.setgid!(g), setuid: (u) => p.setuid!(u) }
}

/** A missing store root is created owned by its parent's owner (the server's profile), so the drop below has someone to become. */
function ensureRoot(root: string): void {
  try { lstatSync(root); return } catch { /* missing */ }
  const owner = (() => { try { return statSync(dirname(root)) } catch { return { uid: 0, gid: 0 } } })()
  mkdirSync(root, { recursive: true, mode: 0o755 })
  const fd = openSync(root, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY)
  try { fchownSync(fd, owner.uid, owner.gid) } finally { closeSync(fd) }
}

/** Owner of the store root, read from an open descriptor of the directory itself (a symlink as the root is refused). */
function storeOwner(root: string): { uid: number; gid: number } {
  ensureRoot(root)
  let fd: number
  try {
    fd = openSync(root, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ELOOP" || code === "ENOTDIR") throw new PublishError(`${root} is not a plain directory (a symlink as the store root is refused)`)
    throw error
  }
  try {
    const info = fstatSync(fd)
    return { uid: info.uid, gid: info.gid }
  } finally {
    closeSync(fd)
  }
}

/**
 * When running as root and the store is owned by someone else, become that user (groups cleared, gid, then uid) and
 * return who. Does nothing for a non-root process or a root-owned store (the store code then refuses any directory
 * root does not own). Throws when the drop cannot be completed or root could be regained.
 */
export function dropToStoreOwner(root: string, identity: ProcessIdentity | null = realIdentity()): { uid: number; gid: number } | null {
  if (!identity || identity.getuid() !== 0) return null
  const owner = storeOwner(root)
  if (owner.uid === 0) return null
  identity.setgroups([])
  identity.setgid(owner.gid)
  identity.setuid(owner.uid)
  let regained = false
  try { identity.setuid(0); regained = true } catch { /* expected: the drop is permanent */ }
  if (regained || identity.getuid() === 0) throw new PublishError("could not drop root privileges for the release store")
  return owner
}

/** Opens the artifact read-only while still root (it may be in a root-only directory); symlinks are refused. */
export function openArtifact(path: string): number {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    if (!fstatSync(fd).isFile()) { closeSync(fd); throw new PublishError(`artifact is not a regular file: ${path}`) }
    return fd
  } catch (error) {
    if (error instanceof PublishError) throw error
    throw new PublishError(`artifact is not a readable regular file: ${path}`)
  }
}
