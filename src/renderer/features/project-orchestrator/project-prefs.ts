/**
 * Sidebar-only preferences for the Projects section, persisted per runtime
 * profile: archived projects (hidden under «Архив») and pinned chats (listed
 * first inside their project). Nothing here changes the project or chat rows.
 */
import { useCallback, useSyncExternalStore } from "react"
import { profileStorage } from "../../lib/profile-storage"

export const ARCHIVED_PROJECTS_KEY = "project-orchestrator:archived-projects"
export const PINNED_CHATS_KEY = "project-orchestrator:pinned-chats"

const listeners = new Map<string, Set<() => void>>()
const cache = new Map<string, { raw: string | null; ids: ReadonlySet<string> }>()

export function readIdSet(key: string): ReadonlySet<string> {
  let raw: string | null = null
  try { raw = profileStorage.getItem(key) } catch { /* storage unavailable: empty set */ }
  const cached = cache.get(key)
  if (cached && cached.raw === raw) return cached.ids
  let ids: ReadonlySet<string> = new Set()
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : []
    if (Array.isArray(parsed)) ids = new Set(parsed.filter((id): id is string => typeof id === "string"))
  } catch { /* corrupt value: treat as empty */ }
  cache.set(key, { raw, ids })
  return ids
}

export function toggleId(key: string, id: string, on: boolean): void {
  const next = new Set(readIdSet(key))
  if (on) next.add(id)
  else next.delete(id)
  try { profileStorage.setItem(key, JSON.stringify([...next])) } catch { /* keep in-memory only */ }
  for (const listener of listeners.get(key) ?? []) listener()
}

function subscribe(key: string, listener: () => void) {
  const set = listeners.get(key) ?? new Set()
  set.add(listener)
  listeners.set(key, set)
  return () => { set.delete(listener) }
}

export function useIdSet(key: string): [ReadonlySet<string>, (id: string, on: boolean) => void] {
  const ids = useSyncExternalStore(
    useCallback((listener: () => void) => subscribe(key, listener), [key]),
    () => readIdSet(key),
    () => readIdSet(key),
  )
  const toggle = useCallback((id: string, on: boolean) => toggleId(key, id, on), [key])
  return [ids, toggle]
}

/** Pinned chats first (stable otherwise). */
export function pinnedFirst<T extends { id: string }>(items: T[], pinned: ReadonlySet<string>): T[] {
  if (pinned.size === 0) return items
  return [...items.filter((item) => pinned.has(item.id)), ...items.filter((item) => !pinned.has(item.id))]
}
