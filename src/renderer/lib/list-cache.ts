/**
 * Stale-while-revalidate for list queries (folders, projects, files, providers): a list opens at once from the
 * cache and refreshes in the background, never an empty screen waiting on the network again. The cache of an
 * allowlist of list queries also survives an app restart (see `persistListQueries`).
 */
import { keepPreviousData, type Query, type QueryClient } from "@tanstack/react-query"
import superjson from "superjson"

/** In-memory life of a list: long enough to outlive a closed dialog and to be saved for the next launch. */
export const LIST_GC_MS = 24 * 60 * 60_000

/** Options of a list query: instant from cache, a background refresh after `staleTime`, previous list while navigating. */
export const LIST_QUERY_OPTIONS = {
  staleTime: 5_000,
  gcTime: LIST_GC_MS,
  placeholderData: keepPreviousData,
} as const

/** Same, without keeping the previous key's data (the rows would belong to another folder or filter). */
export const LIST_CACHE_ONLY_OPTIONS = { staleTime: 15_000, gcTime: LIST_GC_MS } as const

/**
 * The only queries written to disk: small lists that name places and settings. Never chat transcripts, messages,
 * file contents, tokens or anything secret. A new entry must be a list of that kind.
 */
export const PERSISTED_LIST_QUERIES: ReadonlySet<string> = new Set([
  "projects.listServerDirectories",
  "projects.list",
  "fileManager.roots",
  "openaiCompatible.list",
])

export const PERSIST_MAX_BYTES = 512 * 1024
export const PERSIST_MAX_AGE_MS = LIST_GC_MS
export const PERSIST_THROTTLE_MS = 5_000

export type PersistStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">

/** `projects.list` for the key `[["projects", "list"], {...}]` (the shape tRPC's react-query integration builds). */
export function listQueryName(queryKey: readonly unknown[]): string | null {
  const head = queryKey[0]
  return Array.isArray(head) && head.every((part) => typeof part === "string") ? head.join(".") : null
}

export function isPersistableQuery(query: Pick<Query, "queryKey" | "state">): boolean {
  const name = listQueryName(query.queryKey)
  return name !== null && PERSISTED_LIST_QUERIES.has(name) && query.state.status === "success" && query.state.data !== undefined
}

interface Snapshot { v: 1; savedAt: number; queries: Array<{ queryKey: unknown[]; updatedAt: number; data: unknown }> }

/** Persisted-entry cost estimate: the wrapper object around the entries array (version, savedAt, brackets). */
const SNAPSHOT_OVERHEAD = 96

/**
 * Serialise the persistable queries, newest first, dropping the oldest while the result is over `maxBytes`.
 * Each entry is stringified once to learn its size and the snapshot once more at the end (O(n)); the old loop
 * re-stringified the whole cumulative snapshot per candidate (O(n^2)).
 */
export function serializeListCache(client: QueryClient, now = Date.now(), maxBytes = PERSIST_MAX_BYTES): string | null {
  const candidates = client.getQueryCache().getAll().filter((query) => isPersistableQuery(query))
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)
  const kept: Snapshot["queries"] = []
  let budget = SNAPSHOT_OVERHEAD
  for (const query of candidates) {
    const entry = { queryKey: query.queryKey as unknown[], updatedAt: query.state.dataUpdatedAt, data: query.state.data }
    const size = superjson.stringify(entry).length + 1
    if (budget + size > maxBytes) continue
    budget += size
    kept.push(entry)
  }
  // superjson's meta block is not in the estimate: verify once, shed the oldest in the rare case it does not fit
  while (kept.length > 0) {
    const json = superjson.stringify({ v: 1, savedAt: now, queries: kept } satisfies Snapshot)
    if (json.length <= maxBytes) return json
    kept.pop()
  }
  return null
}

/** Cheap fingerprint of what would be saved (which lists, how fresh): equal means the stored snapshot is still right. */
export function listCacheSignature(client: QueryClient): string {
  return client.getQueryCache().getAll().filter((query) => isPersistableQuery(query))
    .map((query) => `${query.queryHash}@${query.state.dataUpdatedAt}`).sort().join("|")
}

/** Put a saved snapshot back into the cache; entries older than `maxAgeMs` or of an unknown list are ignored. */
export function restoreListCache(client: QueryClient, raw: string | null, now = Date.now(), maxAgeMs = PERSIST_MAX_AGE_MS): number {
  if (!raw) return 0
  let snapshot: Snapshot
  try { snapshot = superjson.parse<Snapshot>(raw) } catch { return 0 }
  if (snapshot?.v !== 1 || !Array.isArray(snapshot.queries)) return 0
  let restored = 0
  for (const entry of snapshot.queries) {
    const name = Array.isArray(entry?.queryKey) ? listQueryName(entry.queryKey) : null
    if (!name || !PERSISTED_LIST_QUERIES.has(name) || typeof entry.updatedAt !== "number" || now - entry.updatedAt > maxAgeMs) continue
    if (client.getQueryData(entry.queryKey) !== undefined) continue
    client.setQueryData(entry.queryKey, entry.data, { updatedAt: entry.updatedAt })
    restored += 1
  }
  return restored
}

/**
 * Restore the list cache of `storageKey` and keep saving it (throttled) while the client changes. Storage that
 * is missing, full or blocked never breaks the app. Returns a stop function that flushes once more.
 */
export function persistListQueries(client: QueryClient, storageKey: string, storage: PersistStorage | null, options: { throttleMs?: number } = {}): () => void {
  if (!storage) return () => {}
  try { restoreListCache(client, storage.getItem(storageKey)) } catch { /* unreadable: start empty */ }
  let lastSignature: string | null = null
  const save = () => {
    try {
      const signature = listCacheSignature(client)
      // Same lists at the same freshness as the last write: nothing new to stringify or store
      if (signature === lastSignature) return
      lastSignature = signature
      const json = serializeListCache(client)
      if (json) storage.setItem(storageKey, json)
      else storage.removeItem(storageKey)
    } catch { /* quota or blocked storage: the in-memory cache still works */ }
  }
  let timer: ReturnType<typeof setTimeout> | null = null
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" && event.type !== "removed") return
    if (!isPersistableQuery(event.query) && event.type !== "removed") return
    if (timer) return
    timer = setTimeout(() => { timer = null; save() }, options.throttleMs ?? PERSIST_THROTTLE_MS)
  })
  return () => {
    unsubscribe()
    if (timer) { clearTimeout(timer); timer = null; save() }
  }
}

/** `mkdir`, then invalidate every cached directory listing (the parent's rows changed). */
export async function createServerFolder(deps: { mkdir: () => Promise<unknown>; invalidate: () => Promise<unknown> }): Promise<void> {
  await deps.mkdir()
  await deps.invalidate()
}
