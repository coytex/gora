/**
 * Source-profile fence of the verified transfer (design step 4/5, spec
 * "Cutover succeeds": the Mac stops local writers for that profile).
 *
 * The fence is a marker file next to the database, `data/transfer-fence.json`.
 * The one-off profile transfer (2026-10-16) wrote it at cutover; the desktop
 * honours it at startup: a fenced profile is never opened in local mode
 * (src/main/index.ts). After activation it stays, because the server owns
 * the data.
 *
 * This module is imported by the Electron main process, so it depends on
 * node:fs only — no SQLite, no runtime.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { currentIntlLocale, tm } from "../i18n"

export const TRANSFER_FENCE_FILE = "transfer-fence.json"

export interface TransferFence {
  version: 1
  transferId: string
  fencedAt: number
  reason: string
  /** Server the data moves to (informational). */
  serverBaseUrl?: string
  /** Set once the server profile is active: the fence is permanent until the owner rolls back. */
  activatedAt?: number
}

export function fencePath(dataDir: string): string {
  return join(dataDir, TRANSFER_FENCE_FILE)
}

/** The fence of `dataDir`, or null when the profile is not fenced. A malformed file counts as fenced. */
export function readTransferFence(dataDir: string): TransferFence | null {
  const file = fencePath(dataDir)
  if (!existsSync(file)) return null
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<TransferFence>
    if (parsed && parsed.version === 1 && typeof parsed.transferId === "string") {
      return parsed as TransferFence
    }
  } catch {
    // fall through: unreadable marker still fences
  }
  return { version: 1, transferId: "unknown", fencedAt: 0, reason: `${file} is unreadable` }
}

export function writeTransferFence(dataDir: string, fence: TransferFence): void {
  mkdirSync(dataDir, { recursive: true })
  const file = fencePath(dataDir)
  const tmp = `${file}.tmp`
  writeFileSync(tmp, `${JSON.stringify(fence, null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, file)
}

/** Remove the fence written by `transferId`; refuses to remove another transfer's fence. */
export function clearTransferFence(dataDir: string, transferId: string): boolean {
  const current = readTransferFence(dataDir)
  if (!current) return false
  if (current.transferId !== transferId && current.transferId !== "unknown") {
    throw new Error(`Profile is fenced by transfer ${current.transferId}, not ${transferId}`)
  }
  rmSync(fencePath(dataDir), { force: true })
  rmSync(`${fencePath(dataDir)}.tmp`, { force: true })
  return true
}

export class ProfileFencedError extends Error {
  readonly code = "PROFILE_FENCED" as const

  constructor(readonly fence: TransferFence) {
    super(`Profile is fenced by transfer ${fence.transferId} (${fence.reason})`)
    this.name = "ProfileFencedError"
  }
}

/** Throw when the profile is fenced; local writers call this before opening the database. */
export function assertProfileNotFenced(dataDir: string): void {
  const fence = readTransferFence(dataDir)
  if (fence) throw new ProfileFencedError(fence)
}

/** Message shown by the desktop when it refuses to open a fenced profile. */
export function describeFenceRu(fence: TransferFence): string {
  const when = fence.fencedAt ? new Date(fence.fencedAt).toLocaleString(currentIntlLocale()) : "—"
  const lines = [
    tm("srvMisc.fence.closed", { id: fence.transferId, when }),
    fence.activatedAt
      ? tm("srvMisc.fence.activated")
      : tm("srvMisc.fence.notActivated"),
    tm("srvMisc.fence.wontOpen"),
  ]
  return lines.join("\n")
}

/**
 * PIDs holding the database (or its WAL/SHM) open, via lsof. Returns null when
 * lsof is unavailable (the caller must then ask the owner to confirm the app is
 * closed). Used before fencing: the fence stops NEW writers; a process that
 * already has the file open must be closed by the owner first.
 */
export function findDatabaseHolders(databasePath: string, run: typeof spawnSync = spawnSync): number[] | null {
  const files = [databasePath, `${databasePath}-wal`, `${databasePath}-shm`].filter((file) => existsSync(file))
  if (files.length === 0) return []
  const result = run("lsof", ["-t", "--", ...files], { encoding: "utf8", timeout: 15_000 })
  if (result.error) return null
  // lsof exits 1 when no process matches; stdout is then empty.
  const pids = String(result.stdout ?? "")
    .split(/\s+/)
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value > 0 && value !== process.pid)
  return [...new Set(pids)].sort((a, b) => a - b)
}
