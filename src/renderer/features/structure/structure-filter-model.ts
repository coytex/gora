/**
 * Filter model of the «Структура» tab: pure functions over the merged view (`StructureItemView[]`), plus the
 * per-project persistence of the filter state and the view mode (localStorage, always inside try/catch).
 */
import { getViewportClass } from "../mobile-shell/viewport"
import { ownerStatus, STRUCTURE_NODE_KINDS, STRUCTURE_STATUSES, type OwnerStatus, type StructureItemView, type StructureStatus } from "../../../shared/structure"
import { translate } from "../../lib/i18n"

export type FilterKind = (typeof STRUCTURE_NODE_KINDS)[number]
export const VIEW_MODES = ["map", "data", "processes", "list", "branches"] as const
/**
 * The views of the server layer (its icon-and-number switch). «branches» is the list of checkouts, reached from the branch
 * picker, so it is a place, not a tab: it is never remembered.
 */
export const TAB_MODES: readonly StructureViewMode[] = ["map", "data", "processes", "list"]
export type StructureViewMode = (typeof VIEW_MODES)[number]
export const OWNER_STATUSES: readonly OwnerStatus[] = ["ok", "planned", "attention"]

export interface StructureFilterState {
  /** The owner statuses that are shown (the five internal statuses are not a filter any more). */
  ownerStatuses: OwnerStatus[]
  kinds: Record<FilterKind, boolean>
  search: string
  groupByResource: boolean
  /** Keys of the project's own services that are shown; empty means all of them (and is all a one-backend project has). */
  units: string[]
}

export interface ResourceGroup {
  key: string | null
  label: string
  items: StructureItemView[]
}

const allOn = <K extends string>(keys: readonly K[]): Record<K, boolean> =>
  Object.fromEntries(keys.map((k) => [k, true])) as Record<K, boolean>

export function defaultFilterState(): StructureFilterState {
  return { ownerStatuses: [...OWNER_STATUSES], kinds: allOn(STRUCTURE_NODE_KINDS), search: "", groupByResource: true, units: [] }
}

/** True when status, kind or service filters narrow the view (the search has its own field and is not counted). */
export function filtersActive(state: StructureFilterState): boolean {
  return OWNER_STATUSES.some((s) => !state.ownerStatuses.includes(s)) || STRUCTURE_NODE_KINDS.some((k) => !state.kinds[k]) || state.units.length > 0
}

export function isDefaultFilter(state: StructureFilterState): boolean {
  return state.search.trim() === "" && !filtersActive(state)
}

function matchesSearch(item: StructureItemView, needle: string): boolean {
  if (!needle) return true
  const hay = [item.name, item.path, item.summary, item.method, item.resource].filter(Boolean).join("\n").toLowerCase()
  return hay.includes(needle)
}

/**
 * With services picked, the keys of the node items that stay: everything of the picked units, plus whatever belongs to
 * no unit (an outside service, a shared piece) and is linked straight to one of those. null: no service filter.
 */
export function unitScope(items: readonly StructureItemView[], units: readonly string[]): Set<string> | null {
  if (units.length === 0) return null
  const scope = new Set<string>()
  const loose = new Set<string>()
  for (const item of items) {
    if (item.kind === "link") continue
    if (item.unit && units.includes(item.unit)) scope.add(item.key)
    else if (!item.unit) loose.add(item.key)
  }
  const near: string[] = []
  for (const item of items) {
    if (item.kind !== "link") continue
    const { from, to } = item.details
    if (!from || !to) continue
    if (scope.has(from) && loose.has(to)) near.push(to)
    if (scope.has(to) && loose.has(from)) near.push(from)
  }
  for (const key of near) scope.add(key)
  return scope
}

/**
 * Status, kind, service and search filters. A link item is kept only when both of its ends are visible and its own
 * status is enabled (the map draws those as edges; the list never shows link items as rows).
 */
export function applyFilters(items: StructureItemView[], state: StructureFilterState): StructureItemView[] {
  const needle = state.search.trim().toLowerCase()
  const scope = unitScope(items, state.units)
  const visibleNodes = new Set<string>()
  for (const item of items) {
    if (item.kind === "link") continue
    if (scope && !scope.has(item.key)) continue
    if (state.ownerStatuses.includes(ownerStatus(item.status)) && state.kinds[item.kind] && matchesSearch(item, needle)) visibleNodes.add(item.key)
  }
  return items.filter((item) => {
    if (item.kind !== "link") return visibleNodes.has(item.key)
    const { from, to } = item.details
    return !!from && !!to && state.ownerStatuses.includes(ownerStatus(item.status)) && visibleNodes.has(from) && visibleNodes.has(to)
  })
}

/** Problems first: diverged, in work, draft, found in code; whatever already works goes last. */
const ATTENTION: Record<StructureStatus, number> = { diverged: 0, in_work: 1, draft: 2, found: 3, live: 4 }
export const attentionRank = (status: StructureStatus): number => ATTENTION[status]

/** Stable sort of cards: problem statuses first, input order otherwise. */
export function sortByAttention<T extends { status: StructureStatus }>(items: readonly T[]): T[] {
  return items.map((item, i) => ({ item, i })).sort((a, b) => ATTENTION[a.item.status] - ATTENTION[b.item.status] || a.i - b.i).map((x) => x.item)
}

const isParam = (segment: string) => /^[{:\[<]/.test(segment)

/** `/api/v1/orders` for the endpoints of a group: their common leading path segments, never ending on a parameter. */
export function pathPrefix(items: readonly StructureItemView[]): string | null {
  const paths = items.filter((i) => i.kind === "endpoint" && i.path).map((i) => i.path!.split("?")[0]!.split("/").filter(Boolean))
  if (paths.length === 0) return null
  const common: string[] = []
  for (let i = 0; i < paths[0]!.length; i++) {
    const seg = paths[0]![i]!
    if (isParam(seg) || !paths.every((p) => p[i] === seg)) break
    common.push(seg)
  }
  return common.length ? `/${common.join("/")}` : null
}

/**
 * Groups by `resource`; the «other» group (null) goes last. Groups with a problem status come first, inside a group
 * the problem cards come first; otherwise the input order is kept. Endpoint groups are labelled with their path prefix.
 */
export function groupByResource(items: StructureItemView[]): ResourceGroup[] {
  const map = new Map<string | null, StructureItemView[]>()
  for (const item of items) {
    const key = item.resource ?? null
    const list = map.get(key)
    if (list) list.push(item)
    else map.set(key, [item])
  }
  const groups: ResourceGroup[] = []
  for (const [key, list] of map) {
    if (key !== null) groups.push({ key, label: pathPrefix(list) ?? key, items: sortByAttention(list) })
  }
  const worst = (g: ResourceGroup) => Math.min(...g.items.map((i) => ATTENTION[i.status]))
  groups.sort((a, b) => worst(a) - worst(b))   // Array.sort is stable
  const other = map.get(null)
  if (other) groups.push({ key: null, label: translate("structure.resource.misc"), items: sortByAttention(other) })
  return groups
}

/** Counts per owner status over the non-link items. */
export function countByOwnerStatus(items: StructureItemView[]): Record<OwnerStatus, number> {
  const counts: Record<OwnerStatus, number> = { ok: 0, planned: 0, attention: 0 }
  for (const item of items) if (item.kind !== "link") counts[ownerStatus(item.status)] += 1
  return counts
}

/** Counts per status over the non-link items. */
export function countByStatus(items: StructureItemView[]): Record<StructureStatus, number> {
  const counts = Object.fromEntries(STRUCTURE_STATUSES.map((s) => [s, 0])) as Record<StructureStatus, number>
  for (const item of items) if (item.kind !== "link") counts[item.status] += 1
  return counts
}

// ---- persistence ----

const filtersKey = (projectId: string) => `gora:structure:filters:${projectId}`
/** Before the views became tabs only the map and the data view were read back; the old key keeps just those two. */
const legacyViewKey = (projectId: string) => `gora:structure:view:${projectId}`
const viewKey = (projectId: string) => `gora:structure:view2:${projectId}`
const LEGACY_MODES: readonly StructureViewMode[] = ["map", "data"]

function readBools<K extends string>(raw: unknown, keys: readonly K[]): Record<K, boolean> {
  const out = allOn(keys)
  if (raw && typeof raw === "object") {
    for (const key of keys) {
      const value = (raw as Record<string, unknown>)[key]
      if (typeof value === "boolean") out[key] = value
    }
  }
  return out
}

/** Stage 1 saved five booleans; an owner status stays on while any of the internal statuses behind it was on. */
function readOwnerStatuses(data: Record<string, unknown>): OwnerStatus[] {
  if (Array.isArray(data.ownerStatuses)) return OWNER_STATUSES.filter((s) => (data.ownerStatuses as unknown[]).includes(s))
  const old = readBools(data.statuses, STRUCTURE_STATUSES)
  const on = (list: readonly StructureStatus[]) => list.some((s) => old[s])
  const out: OwnerStatus[] = []
  if (on(["live"])) out.push("ok")
  if (on(["draft", "in_work"])) out.push("planned")
  if (on(["diverged", "found"])) out.push("attention")
  return out
}

export function loadFilterState(projectId: string): StructureFilterState {
  try {
    const raw = window.localStorage.getItem(filtersKey(projectId))
    if (!raw) return defaultFilterState()
    const data = JSON.parse(raw) as Record<string, unknown>
    return {
      ownerStatuses: readOwnerStatuses(data),
      kinds: readBools(data.kinds, STRUCTURE_NODE_KINDS),
      search: typeof data.search === "string" ? data.search.slice(0, 100) : "",
      groupByResource: typeof data.groupByResource === "boolean" ? data.groupByResource : true,
      units: Array.isArray(data.units) ? (data.units as unknown[]).filter((u): u is string => typeof u === "string").slice(0, 50) : [],
    }
  } catch {
    return defaultFilterState()
  }
}

export function saveFilterState(projectId: string, state: StructureFilterState): void {
  try {
    window.localStorage.setItem(filtersKey(projectId), JSON.stringify(state))
  } catch {
    // storage unavailable: the filters simply are not remembered
  }
}

/**
 * The view the owner picked last, or null when none was picked: the tab then chooses by the project. A pick made
 * before the views became tabs is migrated for the map and the data view only (older versions wrote the list and the
 * processes too, but never opened on them).
 */
export function loadViewMode(projectId: string): StructureViewMode | null {
  try {
    const raw = window.localStorage.getItem(viewKey(projectId))
    if (raw !== null) return (TAB_MODES as readonly string[]).includes(raw) ? (raw as StructureViewMode) : null
    // nothing picked since the tabs: an old pick of the map or the data view still counts, an old list or processes pick does not
    const old = window.localStorage.getItem(legacyViewKey(projectId))
    return (LEGACY_MODES as readonly string[]).includes(old ?? "") ? (old as StructureViewMode) : null
  } catch {
    return null
  }
}

/** The view a project opens on: the map of parts; a project with tables and no actions opens on its data. */
export function homeMode(items: readonly Pick<StructureItemView, "kind">[]): StructureViewMode {
  // A phone has no room for the graph: the list view comes first (the canvas stays one tap away)
  if (getViewportClass() === "phone") return "list"
  let actions = 0
  let tables = 0
  for (const item of items) {
    if (item.kind === "endpoint") actions += 1
    else if (item.kind === "table") tables += 1
  }
  return actions === 0 && tables > 0 ? "data" : "map"
}

export function saveViewMode(projectId: string, mode: StructureViewMode): void {
  if (!TAB_MODES.includes(mode)) return
  try {
    window.localStorage.setItem(viewKey(projectId), mode)
  } catch {
    // storage unavailable
  }
}
