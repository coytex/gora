import { atomWithStorage, createJSONStorage } from "jotai/utils"
import { getWindowId } from "../contexts/WindowContext"
import { getProfileKey, LOCAL_PROFILE_KEY } from "./runtime-target"

/**
 * Track which keys have been migrated to avoid repeated migration attempts.
 * This is a per-session cache - once a key is checked, we don't check again.
 */
const migratedKeys = new Set<string>()

/**
 * Storage key of a window-scoped, profile-bound value:
 * `${windowId}:${profileKey}:${key}` (server-runtime slice S10, plan §6.3).
 * The pre-namespacing key was `${windowId}:${key}`; see `windowLegacyStorageKey`.
 */
export function windowProfileStorageKey(key: string): string {
  return `${getWindowId()}:${getProfileKey()}:${key}`
}

/** The key the same value had before profile namespacing. */
export function windowLegacyStorageKey(key: string): string {
  return `${getWindowId()}:${key}`
}

/**
 * Local profile only: find the pre-namespacing value for `key` (window-scoped
 * key, then the older numeric-window-id and un-prefixed keys), move it to the
 * scoped key and return it. The window-scoped legacy key is removed so this
 * runs once; server profiles never read legacy keys.
 */
function migrateLegacyWindowValue(key: string, scopedKey: string): string | null {
  if (getProfileKey() !== LOCAL_PROFILE_KEY) return null
  const legacyWindowKey = windowLegacyStorageKey(key)
  let value = localStorage.getItem(legacyWindowKey)
  let removable: string | null = legacyWindowKey
  if (value === null) {
    // Migration 1: old numeric window ID keys (from the previous implementation)
    value = migrateFromNumericWindowId(key, legacyWindowKey)
    removable = null
  }
  if (value === null) {
    // Migration 2: legacy key without any window prefix
    value = localStorage.getItem(key)
    removable = null
  }
  if (value === null) return null
  try {
    localStorage.setItem(scopedKey, value)
    if (removable) localStorage.removeItem(removable)
    console.log(`[WindowStorage] Migrated ${removable ?? key} to ${scopedKey}`)
  } catch (e) {
    console.warn(`[WindowStorage] Failed to save migrated value for ${scopedKey}:`, e)
  }
  return value
}

/**
 * Read a raw window-scoped, profile-bound value (same key scheme and one-time
 * migration as `atomWithWindowStorage`). For call sites that keep their own
 * JSON handling (pinned chats, open sub-chat ids).
 */
export function readWindowProfileItem(key: string): string | null {
  if (typeof localStorage === "undefined") return null
  const scopedKey = windowProfileStorageKey(key)
  let value = localStorage.getItem(scopedKey)
  if (value === null && !migratedKeys.has(scopedKey)) {
    value = migrateLegacyWindowValue(key, scopedKey)
    migratedKeys.add(scopedKey)
  }
  return value
}

export function writeWindowProfileItem(key: string, value: string): void {
  if (typeof localStorage === "undefined") return
  const scopedKey = windowProfileStorageKey(key)
  try {
    localStorage.setItem(scopedKey, value)
    // A legacy value that was never read must not resurface on a later read.
    if (getProfileKey() === LOCAL_PROFILE_KEY) localStorage.removeItem(windowLegacyStorageKey(key))
  } catch (e) {
    // Handle QuotaExceededError gracefully
    console.error(`[WindowStorage] Failed to save ${scopedKey}:`, e)
  }
}

export function removeWindowProfileItem(key: string): void {
  if (typeof localStorage === "undefined") return
  localStorage.removeItem(windowProfileStorageKey(key))
  if (getProfileKey() === LOCAL_PROFILE_KEY) localStorage.removeItem(windowLegacyStorageKey(key))
}

/**
 * Find and migrate data from old numeric window IDs (e.g., "1:", "5:") to stable ID.
 * This handles migration from the old implementation that used Electron's window.id.
 *
 * Migration is cached per-session to avoid O(n) localStorage scans on every read.
 */
function migrateFromNumericWindowId(key: string, targetWindowKey: string): string | null {
  // Only migrate for "main" window (the primary window)
  if (!targetWindowKey.startsWith("main:")) return null

  // Skip if already checked this key
  if (migratedKeys.has(targetWindowKey)) return null

  // Look for any numeric window ID prefixed key (e.g., "1:agents:selectedProject")
  for (let i = 0; i < localStorage.length; i++) {
    const storageKey = localStorage.key(i)
    if (!storageKey) continue

    // Check if this key matches pattern: <number>:<originalKey>
    const match = storageKey.match(/^(\d+):(.+)$/)
    if (match && match[2] === key) {
      const value = localStorage.getItem(storageKey)
      if (value !== null) {
        console.log(`[WindowStorage] Migrated from numeric ID: ${storageKey} to ${targetWindowKey}`)
        migratedKeys.add(targetWindowKey)
        return value
      }
    }
  }

  // Mark as checked even if nothing found
  migratedKeys.add(targetWindowKey)
  return null
}

/**
 * Creates a storage adapter that prefixes localStorage keys with window ID and
 * profile key (`${windowId}:${profileKey}:${key}`). This allows each Electron
 * window to have its own isolated storage namespace, and keeps a server
 * profile's state apart from the local profile's.
 *
 * On first read, if the scoped key doesn't exist but a legacy key does (local
 * profile only), it moves the data to the scoped key.
 *
 * Migration is performed only once per key per session for performance.
 */
function createWindowScopedStorage<T>() {
  return createJSONStorage<T>(() => ({
    getItem: (key: string) => readWindowProfileItem(key),
    setItem: (key: string, value: string) => writeWindowProfileItem(key, value),
    removeItem: (key: string) => removeWindowProfileItem(key),
  }))
}

/**
 * Atom with storage that is scoped to the current window.
 * Each Electron window has its own isolated storage namespace.
 *
 * Use this for state that should be different per window, like:
 * - Selected chat ID
 * - Selected project
 * - Sidebar open/close states
 * - Terminal states
 *
 * For shared preferences (sidebar width, model settings, etc.),
 * use the regular atomWithStorage instead.
 *
 * @example
 * export const selectedChatIdAtom = atomWithWindowStorage<string | null>(
 *   "agents:selectedChatId",
 *   null,
 *   { getOnInit: true }
 * )
 */
export function atomWithWindowStorage<T>(
  key: string,
  initialValue: T,
  options?: { getOnInit?: boolean }
) {
  return atomWithStorage<T>(
    key,
    initialValue,
    createWindowScopedStorage<T>(),
    options
  )
}
