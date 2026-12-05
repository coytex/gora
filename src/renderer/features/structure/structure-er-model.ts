/**
 * Pure model of the data view: tables from the items, foreign-key edges from column `ref` ("table.column") and from
 * `details.relations`. Edges run child -> parent. Referenced tables that are not in the schema become placeholders.
 */
import { tableKey, type Field, type OwnerStatus, type StructureItemView } from "../../../shared/structure"
import { shownStatus } from "./structure-deviation"

export type ErCardinality = "1" | "N" | "0..1"

export interface ErColumn {
  name: string
  type: string
  primaryKey: boolean
  /** The column references another table. */
  foreignKey: boolean
  /** Nullable or optional: shown muted. */
  nullable: boolean
}
export interface ErTable {
  key: string
  /** Plain title first: the summary, else the table name. */
  title: string
  /** The table name, small, only when it differs from the title. */
  tech: string | null
  status: OwnerStatus
  columns: ErColumn[]
  /** Referenced by a column but not part of the schema. */
  missing: boolean
  /** The search filter does not match: draw dimmed. */
  dim?: boolean
}
export interface ErEdge {
  id: string
  /** Child (holds the foreign key). */
  from: string
  /** Parent. */
  to: string
  /** Column name, shown on hover. */
  column: string | null
  fromCard: ErCardinality
  toCard: ErCardinality
}
export interface ErModel { tables: ErTable[]; edges: ErEdge[] }

const splitRef = (ref: string): { table: string; column: string | null } => {
  const parts = ref.trim().split(".")
  const column = parts.length > 1 ? (parts.pop() ?? null) : null
  return { table: parts.join("."), column }
}

function columnOf(field: Field): ErColumn {
  return { name: field.name, type: field.type, primaryKey: !!field.primaryKey, foreignKey: !!field.ref, nullable: !!(field.nullable || field.optional) }
}

/** Case-insensitive search over the table name, summary and column names. */
export function matchesTable(table: ErTable, needle: string): boolean {
  if (!needle) return true
  const hay = [table.title, table.tech, ...table.columns.map((c) => c.name)].filter(Boolean).join("\n").toLowerCase()
  return hay.includes(needle)
}

export function buildErModel(items: readonly StructureItemView[], search = ""): ErModel {
  const needle = search.trim().toLowerCase()
  const rows = items.filter((i) => i.kind === "table")
  const byKey = new Map(rows.map((i) => [i.key, i]))
  const tables = new Map<string, ErTable>()
  for (const item of rows) {
    const title = item.summary.trim() || item.name
    tables.set(item.key, { key: item.key, title, tech: title === item.name ? null : item.name, status: shownStatus(item.status), columns: (item.details.columns ?? []).map(columnOf), missing: false })
  }

  const edges: ErEdge[] = []
  const seen = new Set<string>()
  const pairs = new Set<string>()
  const parent = (name: string): string => {
    const key = tableKey(name)
    if (!tables.has(key) && !byKey.has(key)) {
      tables.set(key, { key, title: name.split(".").pop() ?? name, tech: null, status: "ok", columns: [], missing: true })
    }
    return key
  }
  const add = (from: string, to: string, column: string | null, fromCard: ErCardinality, toCard: ErCardinality) => {
    const id = `${from}>${to}>${column ?? ""}`
    if (seen.has(id)) return
    seen.add(id)
    pairs.add(`${from}>${to}`)
    edges.push({ id, from, to, column, fromCard, toCard })
  }

  // Column references first: the foreign key itself decides the cardinality
  for (const item of rows) {
    for (const col of item.details.columns ?? []) {
      if (!col.ref) continue
      const ref = splitRef(col.ref)
      if (!ref.table) continue
      const to = parent(ref.table)
      add(item.key, to, col.name, col.unique || col.primaryKey ? "1" : "N", col.nullable || col.optional ? "0..1" : "1")
    }
  }
  // Relations: an fk with `via` that a column already drew is the same edge; one/many add what columns did not say
  for (const item of rows) {
    for (const rel of item.details.relations ?? []) {
      const to = parent(rel.to)
      if (to === item.key) continue
      if (rel.kind === "fk") {
        if (rel.via && seen.has(`${item.key}>${to}>${splitRef(rel.via).column ?? rel.via}`)) continue
        if (pairs.has(`${item.key}>${to}`)) continue
        add(item.key, to, rel.via ? (splitRef(rel.via).column ?? rel.via) : null, "N", "1")
      } else {
        if (pairs.has(`${item.key}>${to}`) || pairs.has(`${to}>${item.key}`)) continue
        add(item.key, to, rel.via ?? null, rel.kind === "one" ? "1" : "N", rel.kind === "one" ? "1" : "N")
      }
    }
  }

  // References the code scan reports as links of their own (a foreign key read from a migration)
  for (const item of items) {
    if (item.kind !== "link" || item.details.relation !== "references") continue
    const { from, to } = item.details
    if (!from || !to || from === to || !tables.has(from) || !tables.has(to)) continue
    if (pairs.has(`${from}>${to}`)) continue
    add(from, to, null, "N", "1")
  }

  const list = [...tables.values()]
  if (needle) for (const t of list) t.dim = !matchesTable(t, needle)
  return { tables: list, edges }
}

/** FK edges of one table (in and out), for the details line. */
export function relatedTables(model: ErModel, key: string): { parents: string[]; children: string[] } {
  return {
    parents: model.edges.filter((e) => e.from === key).map((e) => e.to),
    children: model.edges.filter((e) => e.to === key).map((e) => e.from),
  }
}

// ---- a big schema: tables in frames by part ----

/** More tables than this and the data view is "large": tables sit in folded frames by part, packed into a grid. */
export const LARGE_DATA = 24

export interface ErGroup {
  id: string
  /** The part's name, or the shared name prefix; empty for the leftovers (the view names them from the language pack). */
  label: string
  rest: boolean
  /** Table keys, in the model's order. */
  tables: string[]
}

/**
 * Frames of a big schema. A table goes to the part it belongs to (its `resource`: an AI group that matched it, named
 * by `labels`) when the part holds at least two tables; else to the tables that share its name prefix (`p2p_`, `lp_`, `user_`) when there are at least two;
 * else to the leftovers. Parts first, then prefixes, both by name; the leftovers last.
 */
export function groupTables(model: ErModel, items: readonly StructureItemView[], labels: ReadonlyMap<string, string> = new Map()): ErGroup[] {
  const itemOf = new Map(items.filter((i) => i.kind === "table").map((i) => [i.key, i]))
  const prefixOf = (key: string): string | null => {
    const name = itemOf.get(key)?.name ?? ""
    const cut = name.indexOf("_")
    return cut > 0 ? name.slice(0, cut).toLowerCase() : null
  }
  const parts = new Map<string, ErGroup>()
  const loose: string[] = []
  const resourceOf = (key: string, missing: boolean): string | null => (missing ? null : (itemOf.get(key)?.resource ?? null))
  // a part of one table is no part: a tile that opens into one more tile tells nothing
  const partSize = new Map<string, number>()
  for (const table of model.tables) { const r = resourceOf(table.key, table.missing); if (r) partSize.set(r, (partSize.get(r) ?? 0) + 1) }
  for (const table of model.tables) {
    const resource = resourceOf(table.key, table.missing)
    if (!resource || (partSize.get(resource) ?? 0) < 2) { loose.push(table.key); continue }
    const id = `part:${resource}`
    const group = parts.get(id) ?? { id, label: labels.get(resource) ?? resource, rest: false, tables: [] }
    group.tables.push(table.key)
    parts.set(id, group)
  }
  const prefixCount = new Map<string, number>()
  for (const key of loose) {
    const p = prefixOf(key)
    if (p) prefixCount.set(p, (prefixCount.get(p) ?? 0) + 1)
  }
  const prefixes = new Map<string, ErGroup>()
  const rest: ErGroup = { id: "rest", label: "", rest: true, tables: [] }
  for (const key of loose) {
    const p = prefixOf(key)
    if (!p || (prefixCount.get(p) ?? 0) < 2) { rest.tables.push(key); continue }
    const id = `prefix:${p}`
    const group = prefixes.get(id) ?? { id, label: p, rest: false, tables: [] }
    group.tables.push(key)
    prefixes.set(id, group)
  }
  const byLabel = (a: ErGroup, b: ErGroup) => a.label.localeCompare(b.label)
  return [...[...parts.values()].sort(byLabel), ...[...prefixes.values()].sort(byLabel), ...(rest.tables.length ? [rest] : [])]
}

export interface ErShownEdge extends ErEdge {
  /** Set on a line that stands for several references (an end is a folded frame): how many. */
  count?: number
}

/**
 * The lines to draw when some frames are folded: a reference between two visible tables stays as it is; one that
 * ends in a folded frame is drawn to the frame, and all such references between the same two ends become one line
 * with their count. References inside one folded frame are not drawn.
 */
export function shownEdges(model: ErModel, groupOf: ReadonlyMap<string, string>, open: ReadonlySet<string>): ErShownEdge[] {
  const end = (key: string): string => {
    const group = groupOf.get(key)
    return group && !open.has(group) ? group : key
  }
  const out: ErShownEdge[] = []
  const merged = new Map<string, ErShownEdge>()
  for (const edge of model.edges) {
    const from = end(edge.from)
    const to = end(edge.to)
    if (from === edge.from && to === edge.to) { out.push(edge); continue }
    if (from === to) continue
    const id = `${from}>>${to}`
    const known = merged.get(id)
    if (known) known.count = (known.count ?? 1) + 1
    else merged.set(id, { id, from, to, column: null, fromCard: "N", toCard: "1", count: 1 })
  }
  return [...out, ...merged.values()]
}
