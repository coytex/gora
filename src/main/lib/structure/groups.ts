/**
 * AI groups: the logical grouping of a project's endpoints and tables that an agent makes with `set_groups`. Stored per
 * project (one set per unit), applied at merge time on top of the URL grouping, which stays the fallback.
 */
import { getJson, remove, setJson, type KvSqlite } from "../db/kv"
import { groupsStateSchema, type GroupSet, type GroupsState, type StoredGroup } from "../../../shared/structure"

export const groupsKey = (projectId: string) => `structure.groups.v1:${projectId}`

const emptyState = (): GroupsState => ({ v: 1, sets: {} })

export function loadGroups(projectId: string, sqlite?: KvSqlite): GroupsState {
  try {
    const raw = getJson<unknown>(groupsKey(projectId), sqlite)
    const parsed = raw ? groupsStateSchema.safeParse(raw) : null
    if (parsed?.success) return parsed.data
  } catch { /* fall through */ }
  return emptyState()
}

/** Replaces the set of one unit (`null` = a project without units); the revision of that set goes up by one. */
export function saveGroupSet(projectId: string, unit: string | null, groups: StoredGroup[], now: number, sqlite?: KvSqlite): GroupSet {
  const state = loadGroups(projectId, sqlite)
  const set: GroupSet = { rev: (state.sets[unit ?? ""]?.rev ?? 0) + 1, setAt: now, groups }
  setJson(groupsKey(projectId), { ...state, sets: { ...state.sets, [unit ?? ""]: set } }, sqlite)
  return set
}

/** Back to the URL grouping: drops every set of the project. */
export function resetGroups(projectId: string, sqlite?: KvSqlite): boolean {
  const had = Object.keys(loadGroups(projectId, sqlite).sets).length > 0
  remove(groupsKey(projectId), sqlite)
  return had
}

/** What the tab needs to know: how many groups, when and which revision; undefined when there are none. */
export function aiGroupsInfo(state: GroupsState | null | undefined): { groups: number; setAt: number; rev: number; units: string[] } | undefined {
  const entries = Object.entries(state?.sets ?? {}).filter(([, s]) => s.groups.length > 0)
  if (entries.length === 0) return undefined
  return {
    groups: entries.reduce((n, [, s]) => n + s.groups.length, 0),
    setAt: Math.max(...entries.map(([, s]) => s.setAt)),
    rev: Math.max(...entries.map(([, s]) => s.rev)),
    units: entries.map(([u]) => u).filter(Boolean).sort(),
  }
}

/** The set that applies to items of `unit`: its own, or (a project with at most one unit) the unit-less one. */
export function pickGroupSet(state: GroupsState | null | undefined, unit: string | null | undefined, unitCount: number): GroupSet | null {
  const sets = state?.sets
  if (!sets) return null
  const own = sets[unit ?? ""]
  if (own?.groups.length) return own
  const fallback = unit && unitCount <= 1 ? sets[""] : undefined
  return fallback?.groups.length ? fallback : null
}

const METHOD_PREFIX = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(.+)$/i

/** `*` matches anything; a trailing `/*` also matches the bare prefix; case does not matter. */
export function globToRegExp(glob: string): RegExp {
  let g = glob.trim()
  const bare = g.endsWith("/*")
  if (bare) g = g.slice(0, -2)
  const body = g.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")
  return new RegExp(`^${body}${bare ? "(?:/.*)?" : ""}$`, "i")
}

export interface GroupMatchItem { key: string; kind: string; name: string; path?: string; method?: string }
interface CompiledPattern { method: string | null; path: boolean; re: RegExp }

/** The group name of an item: by key first (across all groups), then by the patterns in group order; null = no group. */
export function groupMatcher(set: GroupSet): (item: GroupMatchItem) => string | null {
  const byKey = new Map<string, string>()
  const patterns: { group: string; compiled: CompiledPattern }[] = []
  for (const g of set.groups) {
    for (const m of g.members) if (!byKey.has(m)) byKey.set(m, g.name)
    for (const p of g.patterns) {
      const mm = METHOD_PREFIX.exec(p.trim())
      const body = (mm ? mm[2]! : p).trim()
      patterns.push({ group: g.name, compiled: { method: mm ? mm[1]!.toUpperCase() : null, path: body.startsWith("/") || !!mm, re: globToRegExp(body) } })
    }
  }
  return (item) => {
    const hit = byKey.get(item.key)
    if (hit) return hit
    if (item.kind === "link") return null
    const path = item.path?.split("?")[0]
    for (const { group, compiled: c } of patterns) {
      if (item.kind === "endpoint") {
        if (!c.path || !path) continue
        if (c.method && (item.method ?? "").toUpperCase() !== c.method) continue
        if (c.re.test(path)) return group
      } else if (!c.path && !c.method && c.re.test(item.name)) return group
    }
    return null
  }
}
