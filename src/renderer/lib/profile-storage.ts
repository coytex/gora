/**
 * Profile-namespaced localStorage (server-runtime slice S10, plan §6.3).
 *
 * Every persisted, profile-bound renderer value lives under
 * `${profileKey}:${key}` (window-scoped values: `${windowId}:${profileKey}:${key}`,
 * see window-storage.ts). The local profile migrates each legacy
 * (pre-namespacing) key exactly once: the value is moved to the scoped key and
 * the legacy key removed, so existing users keep their selected chat, tabs and
 * drafts and nothing is read from the legacy key again. Server profiles never
 * read legacy keys: a preserved chat id on two runtimes must not select the
 * wrong draft or agent.
 */
import { atomWithStorage, createJSONStorage } from "jotai/utils"
import { getProfileKey, LOCAL_PROFILE_KEY } from "./runtime-target"

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage
  } catch {
    return null
  }
}

/** `${profileKey}:${key}`. */
export function profileStorageKey(key: string, profileKey: string = getProfileKey()): string {
  return `${profileKey}:${key}`
}

/**
 * Local profile only: move the first present legacy key's value to
 * `scopedKey` and return it. Returns null when nothing was migrated. The
 * legacy key is removed after a successful write so the migration runs once.
 */
export function migrateLegacyLocalKey(
  storage: StorageLike,
  scopedKey: string,
  legacyKeys: readonly string[],
  profileKey: string = getProfileKey(),
): string | null {
  if (profileKey !== LOCAL_PROFILE_KEY) return null
  for (const legacyKey of legacyKeys) {
    if (legacyKey === scopedKey) continue
    const value = storage.getItem(legacyKey)
    if (value === null) continue
    try {
      storage.setItem(scopedKey, value)
      storage.removeItem(legacyKey)
      console.log(`[ProfileStorage] Migrated ${legacyKey} to ${scopedKey}`)
    } catch (error) {
      console.warn(`[ProfileStorage] Failed to migrate ${legacyKey} to ${scopedKey}:`, error)
    }
    return value
  }
  return null
}

/**
 * Read `key` for the current profile. For the local profile a missing scoped
 * value falls back to (and migrates) the un-prefixed legacy key once.
 */
export function readProfileItem(key: string, storage: StorageLike | null = defaultStorage()): string | null {
  if (!storage) return null
  const profileKey = getProfileKey()
  const scopedKey = profileStorageKey(key, profileKey)
  const value = storage.getItem(scopedKey)
  if (value !== null) return value
  return migrateLegacyLocalKey(storage, scopedKey, [key], profileKey)
}

export function writeProfileItem(key: string, value: string, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return
  const profileKey = getProfileKey()
  storage.setItem(profileStorageKey(key, profileKey), value)
  // A legacy value that was never read must not resurface on a later read.
  if (profileKey === LOCAL_PROFILE_KEY) storage.removeItem(key)
}

export function removeProfileItem(key: string, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return
  const profileKey = getProfileKey()
  storage.removeItem(profileStorageKey(key, profileKey))
  if (profileKey === LOCAL_PROFILE_KEY) storage.removeItem(key)
}

/**
 * Drop-in replacement for `localStorage` where a call site persists
 * profile-bound state under its existing key names. `subscribe` keeps jotai's
 * cross-window sync (the `storage` event) for `atomWithProfileStorage` atoms,
 * which plain `atomWithStorage` atoms had through `window.localStorage`.
 */
export const profileStorage: StorageLike & {
  subscribe: (key: string, callback: (value: string | null) => void) => () => void
} = {
  getItem: (key) => readProfileItem(key),
  setItem: (key, value) => writeProfileItem(key, value),
  removeItem: (key) => removeProfileItem(key),
  subscribe: (key, callback) => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return () => {}
    const scopedKey = profileStorageKey(key)
    const handler = (event: StorageEvent) => {
      if (event.storageArea === defaultStorage() && event.key === scopedKey) callback(event.newValue)
    }
    window.addEventListener("storage", handler)
    return () => window.removeEventListener("storage", handler)
  },
}

/**
 * `atomWithStorage` whose key is namespaced by profile (not by window). Use
 * for app-wide maps keyed by chat / sub-chat ids: provider and model
 * overrides, modes. The legacy un-prefixed key migrates once (local profile).
 */
export function atomWithProfileStorage<T>(key: string, initialValue: T, options?: { getOnInit?: boolean }) {
  return atomWithStorage<T>(key, initialValue, createJSONStorage<T>(() => profileStorage), options)
}
