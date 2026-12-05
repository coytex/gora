/**
 * `impact`: what a change to a request, table, column, token, component, screen, action, journey or process touches. The design links
 * (computed from the model, never stored) and the server's links (the structure view: a request reads or writes a table, calls a service,
 * publishes to a queue) are walked backwards from the changed node: who depends on it, and who depends on them. A visited set makes a
 * cycle harmless and the walk linear in the number of links, so a 400-screen model answers at once.
 *
 * What a change does not travel through: a screen navigating to another is not hit when the other screen's request changes (only a change
 * of the target screen itself reaches the screens that lead to it, one step); an action belongs to its screen, so a hit action hits its screen.
 */
import {
  canonicalEndpointRef, deriveLinks, parseDesignKey, type DesignModel,
} from "../../../../shared/design"
import { PIPELINE_LIMITS, type ImpactHit, type ImpactKind, type ImpactResult, type ImpactTask } from "../../../../shared/design-pipeline"
import { tableKey, type StructureView } from "../../../../shared/structure"
import { resolveEndpointRef } from "../../structure/merge-logic"

type Groups = ImpactResult["groups"]

/** A change to a node reaches `from` of every edge pointing at it. */
interface Edge { from: string; relation: string }

export interface ImpactTaskEntry { key: string; taskId: string; title: string; status: string }

export interface ImpactInput {
  model: Pick<DesignModel, "components" | "screens" | "journeys"> & Partial<Pick<DesignModel, "brand">>
  /** The server structure; null when the project has none (the design side still answers). */
  view: Pick<StructureView, "items"> | null
  /** Tasks by what they build: a screen key, a request key (the server's build task), or `base` (tokens and base components). */
  tasks?: readonly ImpactTaskEntry[]
}

export type ImpactError = { ok: false; error: string }

const METHODS = "GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS"
const BARE_ENDPOINT = new RegExp(`^(?:[a-z0-9][a-z0-9-]*/)?(?:${METHODS}) \\S+$`)

/** How a key an agent or the owner typed is understood. */
export interface ImpactTarget { key: string; kind: ImpactKind; table?: string; column?: string }

/**
 * `endpoint:GET /x` or `GET /x` (a request), `table:orders`, `table:orders.status` or `column:orders.status` (a column of a table),
 * `token:...`, `component:...`, `screen:...`, `screen:...@action`, `journey:...`, `process:...`, `service:...`, `queue:...`.
 */
export function parseImpactTarget(raw: string): ImpactTarget | null {
  const text = raw.trim().replace(/\s+/g, " ")
  if (!text) return null
  const asEndpoint = canonicalEndpointRef(text.startsWith("endpoint:") ? text : BARE_ENDPOINT.test(text) ? `endpoint:${text}` : "")
  if (asEndpoint) return { key: asEndpoint, kind: "request" }
  const col = /^(?:column|table):([a-z0-9][a-z0-9-]*\/)?([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(text)
  if (col) {
    const table = tableKey(col[2]!, col[1] ? col[1].slice(0, -1) : null)
    return { key: `column:${(col[2] ?? "").toLowerCase()}.${col[3]!.toLowerCase()}`, kind: "column", table, column: col[3]!.toLowerCase() }
  }
  const tbl = /^table:(?:([a-z0-9][a-z0-9-]*)\/)?([A-Za-z0-9_-]+)$/.exec(text)
  if (tbl) return { key: tableKey(tbl[2]!, tbl[1] ?? null), kind: "table" }
  const svc = /^(service|queue):([a-z0-9][a-z0-9-]*)$/.exec(text)
  if (svc) return { key: text, kind: svc[1] as "service" | "queue" }
  const p = parseDesignKey(text)
  if (!p) return null
  if (p.kind === "endpoint") return { key: p.key, kind: "request" }
  return { key: p.key, kind: p.kind === "screen" ? "screen" : p.kind === "action" ? "action" : p.kind }
}

const emptyGroups = (): Groups => ({ screens: [], components: [], journeys: [], actions: [], tokens: [], requests: [], tables: [], others: [] })
const emptyCounts = (): ImpactResult["counts"] => ({ screens: 0, components: 0, journeys: 0, actions: 0, tokens: 0, requests: 0, tables: 0, others: 0 })

function groupOf(key: string, serverKinds: ReadonlyMap<string, string>): keyof Groups {
  const known = serverKinds.get(key)
  if (known === "endpoint") return "requests"
  if (known === "table") return "tables"
  if (known) return "others"
  const p = parseDesignKey(key)
  switch (p?.kind) {
    case "screen": return "screens"
    case "action": return "actions"
    case "component": return "components"
    case "token": return "tokens"
    case "journey": return "journeys"
    case "endpoint": return "requests"
    default: return /^table:/.test(key) ? "tables" : "others"
  }
}

export function computeImpact(rawKey: string, input: ImpactInput): ImpactResult | ImpactError {
  const target = parseImpactTarget(rawKey)
  if (!target) return { ok: false, error: `"${rawKey}" is not something impact can follow: use a design key (token:, component:, screen:, screen:...@action, journey:, process:), a request ("GET /api/orders" or endpoint:...), a table (table:orders) or a column (table:orders.status)` }
  const { model, view } = input
  const items = view?.items ?? []
  const serverKinds = new Map<string, string>()
  for (const i of items) if (i.kind !== "link") serverKinds.set(i.key, i.kind)

  // a request written in the design finds its node in the server structure (a unit prefix or a path-parameter name may differ)
  const endpointCache = new Map<string, string>()
  const endpointId = (key: string): string => {
    const hit = endpointCache.get(key)
    if (hit) return hit
    let id = key
    try {
      id = (view ? resolveEndpointRef(view, key) : null) ?? key
    } catch { /* an unresolvable request keeps the key as written */ }
    endpointCache.set(key, id)
    return id
  }
  const nodeId = (key: string): string => (parseDesignKey(key)?.kind === "endpoint" ? endpointId(key) : key)

  const rev = new Map<string, Edge[]>()
  const add = (to: string, edge: Edge) => {
    const list = rev.get(to)
    if (list) list.push(edge)
    else rev.set(to, [edge])
  }
  const navigatedFrom = new Map<string, Edge[]>() // screen -> the screens (through an action) that lead to it
  const designNodes = new Set<string>()
  for (const l of deriveLinks(model)) {
    designNodes.add(l.from)
    if (l.relation === "navigates") {
      const list = navigatedFrom.get(l.to) ?? []
      list.push({ from: l.from, relation: "navigates" })
      navigatedFrom.set(l.to, list)
      continue
    }
    add(nodeId(l.to), { from: l.from, relation: l.relation })
    // an action belongs to its screen: a hit action hits the screen
    const owner = parseDesignKey(l.from)
    if (owner?.kind === "action") add(l.from, { from: owner.screen, relation: "owns" })
  }
  for (const s of model.screens) {
    designNodes.add(s.key)
    for (const a of s.actions) add(`${s.key}@${a.id}`, { from: s.key, relation: "owns" })
  }
  // the server's own links: a change in what a request reads, writes, publishes to or calls reaches the request
  const links = items.filter((i) => i.kind === "link" && i.details.from && i.details.to)
  for (const l of links) add(l.details.to!, { from: l.details.from!, relation: l.details.relation ?? "references" })

  // what is being changed, and the nodes it hits directly
  const notes: string[] = []
  let start = target.key
  let seeds: { key: string; via: string }[] = []
  /** Screens that only lead to the changed screen: listed, but the walk does not go on from them. */
  const terminal = new Set<string>()
  let found = false
  switch (target.kind) {
    case "request": {
      start = endpointId(target.key)
      found = serverKinds.has(start) || rev.has(start)
      seeds = (rev.get(start) ?? []).map((e) => ({ key: e.from, via: start }))
      break
    }
    case "column": {
      const table = resolveTable(target.table!, serverKinds)
      start = table ?? target.table!
      found = !!table
      const holder = items.find((i) => i.key === table)
      const columnKnown = (holder?.details.columns ?? []).some((c) => c.name.toLowerCase() === target.column)
      if (table && holder && !columnKnown && (holder.details.columns?.length ?? 0) > 0) notes.push(`Table ${table} has no column "${target.column}" in the structure; the answer is for the whole table.`)
      // requests whose fields refer to this very column are the exact hits; without any, every request that touches the table may be
      const tableName = table ? table.replace(/^table:(?:[a-z0-9-]+\/)?/, "") : ""
      const exact = items.filter((i) => i.kind === "endpoint" && [...(i.details.inputs ?? []), ...(i.details.outputs ?? [])].some((io) => (io.fields ?? []).some((f) => refersTo(f.ref, tableName, target.column!))))
      const touching = (rev.get(start) ?? []).map((e) => ({ key: e.from, via: start }))
      if (exact.length) seeds = exact.map((e) => ({ key: e.key, via: start }))
      else {
        seeds = touching
        if (touching.length) notes.push(`No request names the column ${target.column} in its fields: every request that reads or writes ${start} may be affected.`)
      }
      break
    }
    case "screen": {
      found = designNodes.has(start) || model.screens.some((s) => s.key === start)
      seeds = [...(rev.get(start) ?? []).map((e) => ({ key: e.from, via: start })), ...(navigatedFrom.get(start) ?? []).map((e) => ({ key: e.from, via: start }))]
      for (const e of navigatedFrom.get(start) ?? []) if (!(rev.get(start) ?? []).some((r) => r.from === e.from)) terminal.add(e.from)
      break
    }
    default: {
      found = target.kind === "token" || target.kind === "component" || target.kind === "action" || target.kind === "journey" || target.kind === "process"
        ? designNodes.has(start) || rev.has(start) || existsInModel(model, start) || serverKinds.has(start)
        : serverKinds.has(start) || rev.has(start)
      seeds = (rev.get(start) ?? []).map((e) => ({ key: e.from, via: start }))
    }
  }

  if (!found) return { ok: false, error: `Nothing in the design or in the server structure has the key ${target.key}${target.kind === "request" ? " (is the request written as METHOD /path?)" : ""}.` } // i18n-ignore: instructions for the model

  // breadth-first from the seeds; a node is visited once, so a cycle (a component in a component) ends the walk
  const depth = new Map<string, ImpactHit>()
  const queue: string[] = []
  const visit = (key: string, d: number, via: string) => {
    if (key === start || depth.has(key)) return
    depth.set(key, { key, depth: d, via })
    queue.push(key)
  }
  for (const s of seeds) visit(s.key, 1, s.via)
  for (let i = 0; i < queue.length; i++) {
    const at = queue[i]!
    if (terminal.has(at)) continue
    const d = depth.get(at)!.depth
    for (const e of rev.get(at) ?? []) visit(e.from, d + 1, at)
  }

  const groups = emptyGroups()
  const counts = emptyCounts()
  for (const hit of depth.values()) {
    const g = groupOf(hit.key, serverKinds)
    counts[g]++
    groups[g].push(hit)
  }
  let truncated = false
  for (const g of Object.keys(groups) as (keyof Groups)[]) {
    groups[g].sort((a, b) => a.depth - b.depth || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    if (groups[g].length > PIPELINE_LIMITS.impactListed) { groups[g] = groups[g].slice(0, PIPELINE_LIMITS.impactListed); truncated = true }
  }

  // the build tasks of what is hit: a screen's task, a request's server task, the base task when tokens or components are involved
  const touched = new Set<string>([start, ...depth.keys()])
  const touchesBase = target.kind === "token" || target.kind === "component" || counts.tokens > 0 || counts.components > 0
  const tasks: ImpactTask[] = []
  for (const t of input.tasks ?? []) {
    if (t.key === "base" ? touchesBase : touched.has(t.key)) tasks.push({ taskId: t.taskId, title: t.title, status: t.status, key: t.key })
  }

  return {
    ok: true, key: target.kind === "column" ? target.key : start, kind: target.kind, groups, counts,
    total: depth.size, dependents: [...depth.keys()].sort(), truncated, tasks, notes,
  }
}

function existsInModel(model: ImpactInput["model"], key: string): boolean {
  const p = parseDesignKey(key)
  if (p?.kind === "component") return model.components.some((c) => c.key === key)
  if (p?.kind === "journey") return model.journeys.some((j) => j.key === key)
  if (p?.kind === "token") return [...(model.brand?.tokens ?? []), ...(model.brand?.overrides ?? []).flatMap((o) => o.tokens)].some((t) => t.key === key)
  if (p?.kind === "action") return model.screens.some((s) => s.actions.some((a) => `${s.key}@${a.id}` === key))
  return false
}

/** The table node for a key like `table:orders` (a unit prefix on either side is tolerated). */
function resolveTable(key: string, serverKinds: ReadonlyMap<string, string>): string | null {
  if (serverKinds.get(key) === "table") return key
  const bare = key.replace(/^table:(?:[a-z0-9-]+\/)?/, "")
  const hits = [...serverKinds].filter(([k, kind]) => kind === "table" && k.replace(/^table:(?:[a-z0-9-]+\/)?/, "") === bare).map(([k]) => k)
  return hits.length === 1 ? hits[0]! : null
}

/** A field's column reference ("orders.status", "public.orders.status") names this column of this table. */
const refersTo = (ref: string | undefined, table: string, column: string): boolean => {
  if (!ref) return false
  const parts = ref.toLowerCase().split(".")
  const col = parts.pop(), tbl = parts.pop()
  return col === column && !!tbl && tbl.replace(/[^a-z0-9]/g, "") === table.replace(/[^a-z0-9]/g, "")
}
