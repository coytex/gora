/**
 * Memo for the structure queries. The merged view is a pure function of the stored layers (plan, code snapshots, reported
 * items, claims, groups, logic, notes, processes, mode), the locale and a coarse clock, so one cheap stamp of the raw kv
 * strings (length + md5) says whether the last answer is still right. The renderer polls these queries; without the memo
 * every poll re-parsed and re-merged megabytes and the garbage filled the heap.
 * Bounded: one entry per (query, project, argument), LRU, at most MAX_ENTRIES. The builders are synchronous, so two
 * identical concurrent requests can never interleave: the second one simply finds the first one's entry.
 */
import { createHash } from "node:crypto"
import { getMany, type KvSqlite } from "../db/kv"
import { currentLocale } from "../i18n"
import { isBranchSource } from "../../../shared/project-branches"
import { groupsKey } from "./groups"
import { structureKeys } from "./kv-store"

export const MAX_ENTRIES = 24
/** Time-driven parts of the merge (stale flag, claim TTL, overlay age) move at most this late. */
export const CLOCK_BUCKET_MS = 15_000

interface Entry { stamp: string; value: unknown }
const entries = new Map<string, Entry>()
const sqliteIds = new WeakMap<object, number>()
let nextSqliteId = 1
const hasher = (s: string) => createHash("md5").update(s).digest("base64")

export const viewCacheStats = { hits: 0, misses: 0 }
export const viewCacheSize = () => entries.size
export function clearViewCache(): void {
  entries.clear()
  viewCacheStats.hits = 0
  viewCacheStats.misses = 0
}

function sqliteId(sqlite?: KvSqlite): number {
  if (!sqlite) return 0
  let id = sqliteIds.get(sqlite)
  if (!id) { id = nextSqliteId++; sqliteIds.set(sqlite, id) }
  return id
}

/** Stamp of every input of the merge. `extra` carries what the caller computed itself (active claims). */
export function structureStamp(projectId: string, now: number, extra: string, sqlite?: KvSqlite): string {
  const base = [
    structureKeys.mode(projectId), structureKeys.plan(projectId), structureKeys.code(projectId, "main"), structureKeys.codeIndex(projectId),
    structureKeys.reported(projectId), structureKeys.claims(projectId), structureKeys.logic(projectId, "main"), structureKeys.notes(projectId),
    structureKeys.processes(projectId), groupsKey(projectId),
  ]
  const first = getMany(base, sqlite)
  const index = first.get(structureKeys.codeIndex(projectId))
  let sources: string[] = []
  try { const parsed = index ? JSON.parse(index) : []; if (Array.isArray(parsed)) sources = parsed.filter((s): s is string => typeof s === "string" && s !== "main" && !isBranchSource(s)) } catch { /* no overlays */ }
  const overlay = sources.length > 0 ? getMany(sources.map((s) => structureKeys.code(projectId, s)), sqlite) : new Map<string, string | null>()
  const parts: string[] = []
  for (const map of [first, overlay]) for (const [k, v] of map) parts.push(`${k}=${v === null ? "-" : `${v.length}:${hasher(v)}`}`)
  parts.sort()
  // tests switch the golden-fixture answers with an env flag: part of the stamp, so a cached answer of the other mode is not reused
  const fixture = process.env.NODE_ENV === "test" ? `fx:${process.env.STRUCTURE_LOGIC_NO_FIXTURE ?? ""}` : ""
  return `${currentLocale()}|${Math.floor(now / CLOCK_BUCKET_MS)}|${hasher(extra)}|${fixture}|${parts.join(";")}`
}

/** Stamp of one branch's own layers (its code and logic snapshots); the main stamp leaves them out so they are hashed only when that branch is shown. */
export function branchStamp(projectId: string, source: string, sqlite?: KvSqlite): string {
  const got = getMany([structureKeys.code(projectId, source), structureKeys.logic(projectId, source)], sqlite)
  return [...got].map(([k, v]) => `${k}=${v === null ? "-" : `${v.length}:${hasher(v)}`}`).sort().join(";")
}

/** `compute` runs only when the stamp changed; `stampOf` must be cheap. */
export function memoized<T>(kind: string, projectId: string, arg: string, sqlite: KvSqlite | undefined, stampOf: () => string, compute: () => T): T {
  const key = `${kind}|${sqliteId(sqlite)}|${projectId}|${arg}`
  const stamp = stampOf()
  const hit = entries.get(key)
  if (hit && hit.stamp === stamp) {
    entries.delete(key); entries.set(key, hit) // LRU touch
    viewCacheStats.hits++
    return hit.value as T
  }
  viewCacheStats.misses++
  const value = compute()
  entries.delete(key)
  entries.set(key, { stamp, value })
  while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value as string)
  return value
}
