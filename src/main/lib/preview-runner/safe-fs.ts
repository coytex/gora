/**
 * File access for the files the runner keeps inside a project (`.gora/…`). The
 * project folder may come from a clone of somebody else's repository, so a link
 * there must never turn the runner's own writes or reads into access to another
 * file: `.gora` has to be a plain folder, the files in it are replaced (never
 * written through a link) and opened with O_NOFOLLOW.
 */
import { closeSync, constants, openSync, unlinkSync, writeSync } from "node:fs"
import { lstat, open } from "node:fs/promises"
import { dirname, join } from "node:path"
import { PREVIEW_RECIPE_PATH } from "../../../shared/preview-runner"

const NOFOLLOW = constants.O_NOFOLLOW ?? 0

export class UnsafeGoraPathError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "UnsafeGoraPathError"
  }
}

/** `absent` or `ok` (a plain folder); throws when `.gora` is a link or not a folder. */
export async function goraDirState(root: string): Promise<"absent" | "ok"> {
  const info = await lstat(join(root, dirname(PREVIEW_RECIPE_PATH))).catch(() => null)
  if (!info) return "absent"
  if (info.isSymbolicLink() || !info.isDirectory()) throw new UnsafeGoraPathError("the .gora folder of the project is a link or not a folder")
  return "ok"
}

/** Open a new file for writing at `path`, replacing whatever is there (a link is removed, not followed). */
export function openFresh(path: string, mode = 0o644): number {
  try {
    unlinkSync(path)
  } catch {
    /* not there */
  }
  return openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, mode)
}

export function writeFresh(path: string, data: string): void {
  const fd = openFresh(path)
  try {
    writeSync(fd, data)
  } finally {
    closeSync(fd)
  }
}

/** Read a regular file that is not a link; null when it does not exist; throws UnsafeGoraPathError for a link. */
export async function readPlain(path: string): Promise<string | null> {
  const info = await lstat(path).catch(() => null)
  if (!info) return null
  if (info.isSymbolicLink() || !info.isFile()) throw new UnsafeGoraPathError("not a regular file")
  const handle = await open(path, constants.O_RDONLY | NOFOLLOW)
  try {
    return await handle.readFile("utf8")
  } finally {
    await handle.close()
  }
}
