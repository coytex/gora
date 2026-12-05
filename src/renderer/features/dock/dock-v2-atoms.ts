/**
 * State of the v2 layout: `gora:dock:v2`, read and written apart from `gora:dock:v1` (which v2 never touches).
 *
 * - One in-memory copy per profile. Reads come from memory, so a drag never waits for localStorage.
 * - Writes go to storage debounced (300 ms, at most one second late) and once more on `pagehide`.
 * - Several windows of a profile share the key. Every project layout carries a `rev`; a `storage` event with a higher
 *   `rev` replaces the local copy and is never written back, so two windows cannot overwrite each other in a loop.
 * - A damaged store is replaced by an empty one (every project starts from the default) and the engine tells the owner.
 */
import { atom } from "jotai"
import { atomFamily } from "jotai/utils"
import { profileStorageKey, readProfileItem, writeProfileItem } from "../../lib/profile-storage"
import { getProfileKey } from "../../lib/runtime-target"
import { DOCK_HINT_STORAGE_KEY } from "./dock-atoms"
import {
  type DockStoreV2,
  type ProjectLayoutV2,
  DOCK_V2_STORAGE_KEY,
  emptyDockStoreV2,
  layoutV2ForProject,
  newerLayout,
  parseDockStoreV2,
  sanitizeDockStoreV2,
  withProjectLayoutV2,
} from "./dock-layout-v2"
export { dockV2ActivateAtom, dockV2CollapseAtom, dockV2ShownAtom, dockV2ShownWriteAtom, type DockActivateRequest, type DockCollapseRequest } from "./dock-v2-runtime"

export const DOCK_V2_WRITE_DELAY_MS = 300
export const DOCK_V2_WRITE_MAX_WAIT_MS = 1000

// ============================================================================
// The in-memory copy
// ============================================================================

interface Entry {
  store: DockStoreV2
  /** The text of the store was damaged when it was read */
  damaged: boolean
  /** A newer build wrote the stored text: nothing is saved over it */
  readOnly: boolean
  dirty: boolean
  timer: ReturnType<typeof setTimeout> | null
  firstDirtyAt: number
  listening: boolean
}

const entries = new Map<string, Entry>()
const revisionListeners = new Set<() => void>()

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage
  } catch {
    return null
  }
}

function notify() {
  for (const listener of revisionListeners) listener()
}

function persist(profileKey: string, entry: Entry) {
  if (entry.timer) clearTimeout(entry.timer)
  entry.timer = null
  if (!entry.dirty) return
  entry.dirty = false
  if (entry.readOnly) return
  try {
    const storage = browserStorage()
    if (storage && getProfileKey() === profileKey) writeProfileItem(DOCK_V2_STORAGE_KEY, JSON.stringify(entry.store), storage)
  } catch (error) {
    // Quota or a blocked storage: the layout still works in memory, it is only not remembered
    console.warn("[dock] could not save the layout:", error)
  }
}

function schedulePersist(profileKey: string, entry: Entry) {
  const now = Date.now()
  if (!entry.dirty) entry.firstDirtyAt = now
  entry.dirty = true
  if (entry.timer) clearTimeout(entry.timer)
  const wait = Math.max(0, Math.min(DOCK_V2_WRITE_DELAY_MS, entry.firstDirtyAt + DOCK_V2_WRITE_MAX_WAIT_MS - now))
  entry.timer = setTimeout(() => persist(profileKey, entry), wait)
}

function onStorageEvent(profileKey: string, event: StorageEvent) {
  if (event.key !== profileStorageKey(DOCK_V2_STORAGE_KEY, profileKey)) return
  const entry = entries.get(profileKey)
  if (!entry) return
  const incoming = sanitizeDockStoreV2(safeParse(event.newValue))
  if (!incoming) return
  let projects = entry.store.projects
  let changed = false
  for (const [key, layout] of Object.entries(incoming.projects)) {
    const winner = newerLayout(projects[key], layout)
    if (winner !== projects[key]) {
      projects = { ...projects, [key]: winner! }
      changed = true
    }
  }
  if (!changed) return
  // Applied without writing it back
  entry.store = { ...entry.store, projects }
  notify()
}

function safeParse(text: string | null): unknown {
  if (text === null) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function entryFor(): { profileKey: string; entry: Entry } {
  const profileKey = getProfileKey()
  let entry = entries.get(profileKey)
  if (!entry) {
    let text: string | null = null
    try {
      text = readProfileItem(DOCK_V2_STORAGE_KEY, browserStorage())
    } catch {
      text = null
    }
    const { store, damaged, future, migrated } = parseDockStoreV2(text)
    if (damaged) console.warn("[dock] the saved layout is damaged, starting from the default")
    entry = { store, damaged, readOnly: future, dirty: false, timer: null, firstDirtyAt: 0, listening: false }
    entries.set(profileKey, entry)
    if (migrated && !future) {
      // Layouts of an older generation were replaced by the default: save that once, and tell the owner once
      schedulePersist(profileKey, entry)
      try {
        const storage = browserStorage()
        if (storage && readProfileItem(DOCK_HINT_STORAGE_KEY, storage) === null) {
          writeProfileItem(DOCK_HINT_STORAGE_KEY, JSON.stringify("pending"), storage)
        }
      } catch {
        // No storage: no hint
      }
    }
  }
  if (!entry.listening && typeof window !== "undefined" && typeof window.addEventListener === "function") {
    entry.listening = true
    const live = entry
    window.addEventListener("storage", (event) => onStorageEvent(profileKey, event))
    window.addEventListener("pagehide", () => persist(profileKey, live))
  }
  return { profileKey, entry }
}

/** The whole v2 store (a copy of the reference, never mutate). */
export function readDockStoreV2(): DockStoreV2 {
  return entryFor().entry.store
}

/** True once after a damaged store was read: the engine tells the owner. */
export function takeDamagedFlag(): boolean {
  const { entry } = entryFor()
  const damaged = entry.damaged
  entry.damaged = false
  return damaged
}

/** Write one project's layout into memory and schedule the save. Returns the layout as stored. */
export function writeProjectLayoutV2(projectKey: string, layout: ProjectLayoutV2): void {
  const { profileKey, entry } = entryFor()
  entry.store = withProjectLayoutV2(entry.store, projectKey, layout)
  schedulePersist(profileKey, entry)
  notify()
}

/** Save now (tests, and anywhere the page is about to go away). */
export function flushDockStoreV2(): void {
  const { profileKey, entry } = entryFor()
  persist(profileKey, entry)
}

/** Tests only: forget the memory copy. */
export function resetDockV2ForTests(): void {
  for (const entry of entries.values()) if (entry.timer) clearTimeout(entry.timer)
  entries.clear()
  revisionListeners.clear()
}

// ============================================================================
// Atoms
// ============================================================================

const revisionAtom = (() => {
  const base = atom(0)
  base.onMount = (set) => {
    const listener = () => set((n) => n + 1)
    revisionListeners.add(listener)
    // The copy may have changed between the first read and the mount
    listener()
    return () => {
      revisionListeners.delete(listener)
    }
  }
  return base
})()

/** The v2 layout of a project (read-only): its own, else the default. */
export const dockV2LayoutAtomFamily = atomFamily((projectKey: string) =>
  atom((get): ProjectLayoutV2 => {
    get(revisionAtom)
    return layoutV2ForProject(readDockStoreV2(), projectKey)
  }),
)

/** Update a project's layout. `update` returns the same object for «nothing changed». The `rev` is bumped by the helpers. */
export const dockV2UpdateAtom = atom(
  null,
  (get, set, arg: { projectKey: string; update: (prev: ProjectLayoutV2) => ProjectLayoutV2 }): boolean => {
    const prev = get(dockV2LayoutAtomFamily(arg.projectKey))
    const next = arg.update(prev)
    if (next === prev) return false
    writeProjectLayoutV2(arg.projectKey, next)
    set(revisionAtom, (n) => n + 1)
    return true
  },
)
