/**
 * One-time carry-over of the owner's renderer state after a verified profile
 * transfer (server-runtime profile transfer, cutover).
 *
 * The transfer moves the local profile's database to the server and preserves
 * every chat / sub-chat / document id, but the renderer's own state (unsent
 * drafts, open sub-chat tabs, selected chat, pinned items, provider / model
 * overrides, diary tabs, hub selection) lives in localStorage under the
 * "local" profile key, and a server profile never reads those keys. When the
 * desktop runtime target carries `transferredFrom` (written by the cutover,
 * non-secret), the first load of the server profile COPIES that state to the
 * server profile's namespace:
 *
 *   profile-storage   `${profileKey}:${key}`                   (atomWithProfileStorage, profileStorage)
 *   window-storage    `${windowId}:${profileKey}:${key}`       (atomWithWindowStorage, sub-chat tabs, pinned)
 *   drafts            `agent-drafts:${profileKey}`
 *
 * Rules:
 *   - copy, never move: the local keys stay intact, so switching back to the
 *     local runtime still works;
 *   - never overwrite: a destination key that already exists is kept;
 *   - exactly once per transfer: marker `gora:profile-carryover:<serverId>/<profileId>:<transferId>`
 *     (not itself profile-scoped, so it is never copied);
 *   - only the three key families above are touched; nothing else in
 *     localStorage is read or copied (there are no secrets in localStorage).
 *
 * Must run after `loadRuntimeTarget()` and BEFORE the app modules are imported:
 * persisted atoms read their keys at module evaluation (`getOnInit`).
 */
import { LOCAL_PROFILE_KEY, profileKeyOf, type RuntimeTargetStatus } from "./runtime-target"

export const PROFILE_CARRYOVER_MARKER_PREFIX = "gora:profile-carryover:"

/** The subset of `Storage` the carry-over needs (a `Storage` or a test fake). */
export type CarryoverStorage = Pick<Storage, "getItem" | "setItem" | "key" | "length">

export interface CarryoverResult {
  /** The copy ran in this call (false: nothing to do, already done, or storage unavailable). */
  ran: boolean
  /** Why it did not run; null when it ran. */
  skippedReason: "no-storage" | "not-server" | "no-transfer" | "unsupported-source" | "already-done" | null
  copied: number
  /** Destination key already existed (never overwritten). */
  kept: number
  /** Destination write failed (quota); the marker is not set, so the next launch retries. */
  failed: number
}

/** Window ids are the main window's stable ids ("main", "window-2", …); never contain ":" or "/". */
const WINDOW_ID = "[A-Za-z0-9_.-]+"
const DRAFTS_KEY_PREFIX = "agent-drafts:"

export function profileCarryoverMarkerKey(serverProfileKey: string, transferId: string): string {
  return `${PROFILE_CARRYOVER_MARKER_PREFIX}${serverProfileKey}:${transferId}`
}

/**
 * Map a localStorage key of the `sourceProfileKey` namespace to the same key
 * under `targetProfileKey`, or null when the key is not in a known profile
 * scoped family.
 */
export function carryoverTargetKey(key: string, sourceProfileKey: string, targetProfileKey: string): string | null {
  // profile-storage: `${profileKey}:${key}`
  const profilePrefix = `${sourceProfileKey}:`
  if (key.startsWith(profilePrefix) && key.length > profilePrefix.length) {
    return `${targetProfileKey}:${key.slice(profilePrefix.length)}`
  }
  // drafts: `agent-drafts:${profileKey}` (exact)
  if (key === `${DRAFTS_KEY_PREFIX}${sourceProfileKey}`) return `${DRAFTS_KEY_PREFIX}${targetProfileKey}`
  // window-storage: `${windowId}:${profileKey}:${key}`
  const windowMatch = new RegExp(`^(${WINDOW_ID}):${escapeRegExp(sourceProfileKey)}:(.+)$`).exec(key)
  if (windowMatch) return `${windowMatch[1]}:${targetProfileKey}:${windowMatch[2]}`
  return null
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function defaultStorage(): CarryoverStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage
  } catch {
    return null
  }
}

function skipped(reason: NonNullable<CarryoverResult["skippedReason"]>): CarryoverResult {
  return { ran: false, skippedReason: reason, copied: 0, kept: 0, failed: 0 }
}

/**
 * Copy the transferred-from profile's renderer state to the server profile
 * `status` names, once per transfer. Safe to call on every boot.
 */
export function carryOverTransferredProfile(
  status: RuntimeTargetStatus | null,
  storage: CarryoverStorage | null = defaultStorage(),
): CarryoverResult {
  if (!status || status.kind !== "server" || !status.serverId || !status.profileId) return skipped("not-server")
  const transferred = status.transferredFrom
  if (!transferred || !transferred.transferId) return skipped("no-transfer")
  if (transferred.profileKey !== LOCAL_PROFILE_KEY) return skipped("unsupported-source")
  if (!storage) return skipped("no-storage")

  const targetProfileKey = profileKeyOf(status)
  const markerKey = profileCarryoverMarkerKey(targetProfileKey, transferred.transferId)

  try {
    if (storage.getItem(markerKey) !== null) return skipped("already-done")
  } catch {
    return skipped("no-storage")
  }

  const sourceKeys: string[] = []
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index)
    if (key) sourceKeys.push(key)
  }

  let copied = 0
  let kept = 0
  let failed = 0
  for (const key of sourceKeys) {
    const targetKey = carryoverTargetKey(key, transferred.profileKey, targetProfileKey)
    if (!targetKey || targetKey === key) continue
    try {
      if (storage.getItem(targetKey) !== null) {
        kept += 1
        continue
      }
      const value = storage.getItem(key)
      if (value === null) continue
      storage.setItem(targetKey, value)
      copied += 1
    } catch (error) {
      failed += 1
      console.warn(`[profile-carryover] could not copy ${key} to ${targetKey}:`, error)
    }
  }

  // A failed write (quota) leaves the marker unset so the next launch retries the
  // remaining keys; existing destination keys are never overwritten, so a retry is safe.
  if (failed === 0) {
    try {
      storage.setItem(markerKey, JSON.stringify({ from: transferred.profileKey, copied, kept, at: Date.now() }))
    } catch (error) {
      console.warn(`[profile-carryover] could not write marker ${markerKey}:`, error)
    }
  }
  console.log(
    `[profile-carryover] ${transferred.profileKey} → ${targetProfileKey} (transfer ${transferred.transferId}): ` +
      `${copied} copied, ${kept} kept, ${failed} failed`,
  )
  return { ran: true, skippedReason: null, copied, kept, failed }
}
