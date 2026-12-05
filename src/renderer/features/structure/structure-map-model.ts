/**
 * Pure model of the map: the server's code graph (apps, modules, endpoints, tables, services, queues, aggregated edges)
 * merged with the plan layer (items and their draft link items), grouped into collapsible groups, edges merged per
 * pair of displayed nodes, plus the path-focus closures. No React, no layout here.
 *
 * A project of several own services (`opts.units`) gets one more level: every unit is a container that holds its
 * groups and leaves, links between units run between the containers, outside services stay outside all of them.
 */
import { MAP_RELATIONS, isStaticFileRoute, resourceLabels, type OwnerStatus, type StructureItemView, type UnitView } from "../../../shared/structure"
import { plainTitle, shownStatus } from "./structure-deviation"
import { bundleEdges as bundleGraphEdges, DENSE_EDGES, focusClosure, focusStarts, gridSpecOf as gridSpecOfGraph, isBusy, isDense, linesOf as linesOfGraph, MAX_CARD_LINES, type Bundle } from "./canvas/graph"
import type { GridSpecNode } from "./canvas/grid"
import { UNIT_LINK_KIND, unitOfPath } from "./structure-units-model"

export type MapRelationId = (typeof MAP_RELATIONS)[number] | "references"
export type MapNodeKind = "app" | "endpoint" | "module" | "table" | "service" | "queue"

/** What the server sends (`structure.map`); structurally the same as the shared zod types, kept loose on purpose. */
export interface WireNode { key: string; kind: MapNodeKind; label: string; group?: string; file?: string }
export interface WireEdge { id: string; from: string; to: string; relation: (typeof MAP_RELATIONS)[number]; count: number }
export interface WireApp { key: string; name: string }
export interface MapWire { nodes: readonly WireNode[]; edges: readonly WireEdge[]; apps?: readonly WireApp[]; truncated?: boolean }

/** With this many leaves or fewer, the map opens with every group expanded. */
export const AUTO_EXPAND_MAX = 15
/** More leaves than this and the map is "large": tables, outside services and queues fold into one group each. */
export const LARGE_MAP = 60
/** Above this many displayed nodes the map keeps groups collapsed and shows a hint. */
export const MAX_DISPLAYED = 400
/** A big structure keeps its service containers open (groups folded) while this many nodes or fewer are displayed. */
export const UNITS_OPEN_MAX = 40

export interface MapLeaf {
  key: string
  kind: MapNodeKind
  /** Plain title first. */
  title: string
  /** Technical label (`POST /api/v1/orders`, table name); null when it would repeat the title. */
  tech: string | null
  status: OwnerStatus
  /** False for nodes with no item behind them (modules, apps): drawn neutral, without a status dot. */
  known: boolean
  /** Group id, when the leaf belongs to a group. */
  group: string | null
  /** Key of the project's own service the leaf sits in; null outside every container (and always without units). */
  unit: string | null
}
export interface MapGroup {
  id: string
  kind: "endpoint" | "module" | "table" | "service" | "queue"
  /** Empty for a table, service or queue group and for a large map's leftover endpoints («~files», «~misc»): the view names them from the language pack. */
  label: string
  members: string[]
  status: OwnerStatus
  /** The service the whole group belongs to (groups never span services). */
  unit: string | null
}
/** One of the project's own services as a container of the map. */
export interface MapUnit {
  id: string
  key: string
  name: string
  /** Keys of the leaves inside. */
  members: string[]
  status: OwnerStatus
  /** Known from the plan only: drawn as a draft. */
  planned: boolean
  recognised: boolean
}

export interface DisplayNode {
  id: string
  type: "leaf" | "group" | "unit"
  leaf?: MapLeaf
  group?: MapGroup
  unit?: MapUnit
  /** A group or a service shown folded into one node. */
  collapsed?: boolean
  /** Member of an open container (a group, or a service): the id of that container. */
  parent?: string
  children?: string[]
}
export interface DisplayEdge {
  id: string
  from: string
  to: string
  relations: MapRelationId[]
  /** Underlying edges merged into this one. */
  count: number
  planned: boolean
  /** Every merged edge is a guess («вероятно»): drawn dashed. */
  likely: boolean
}
export interface MapGraph {
  nodes: DisplayNode[]
  edges: DisplayEdge[]
  groups: MapGroup[]
  /** The service containers; empty for a one-backend project. */
  units: MapUnit[]
  leaves: Map<string, MapLeaf>
  /** Displayed node count above MAX_DISPLAYED: groups were forced shut. */
  tooMany: boolean
  /** More than LARGE_MAP leaves: tables, services and queues are folded into one group each. */
  large: boolean
}

const STATUS_RANK: Record<OwnerStatus, number> = { attention: 0, planned: 1, ok: 2 }
export const worstStatus = (list: readonly OwnerStatus[]): OwnerStatus =>
  list.reduce<OwnerStatus>((worst, s) => (STATUS_RANK[s] < STATUS_RANK[worst] ? s : worst), "ok")

export const RELATION_ORDER: MapRelationId[] = [...MAP_RELATIONS, "references"]
const sortRelations = (list: Iterable<MapRelationId>): MapRelationId[] => [...new Set(list)].sort((a, b) => RELATION_ORDER.indexOf(a) - RELATION_ORDER.indexOf(b))

const CODE_KINDS = new Set(["endpoint", "table", "service", "queue"])

function techLabel(item: StructureItemView): string {
  return item.kind === "endpoint" && item.method ? `${item.method} ${item.path ?? ""}`.trim() : item.name
}
function leafOf(node: WireNode | null, item: StructureItemView | undefined, kind: MapNodeKind, key: string): MapLeaf {
  if (item) {
    const tech = techLabel(item)
    const title = plainTitle(item, tech)
    return { key, kind, title, tech: title === tech ? null : tech, status: shownStatus(item.status), known: true, group: null, unit: null }
  }
  return { key, kind, title: node?.label ?? key, tech: null, status: "ok", known: false, group: null, unit: null }
}

/** A page of the site: a GET outside the API (`/wallet`, `/blog/{slug}`). */
const isPageRoute = (item: { method?: string; path?: string }): boolean =>
  (item.method ?? "GET").toUpperCase() === "GET" && !!item.path && !item.path.split("/").some((seg) => /^(api|v\d+|graphql|rpc)$/i.test(seg))

const lastSegments = (dir: string, n = 2) => dir.split("/").filter(Boolean).slice(-n).join("/") || dir

/**
 * Merge wire graph and items into leaves and edges, then group and fold. `expanded` holds the ids of the groups that
 * are open; `items` is the filtered view, so a code node whose item was filtered out is dropped with its edges.
 */
export interface MapOptions {
  viaModules?: boolean
  /** The project's own services to draw as containers (already narrowed by the service filter); none: no such level. */
  units?: readonly UnitView[]
}

export const unitNodeId = (key: string): string => `unit:${key}`

export function buildMapGraph(wire: MapWire | null | undefined, items: readonly StructureItemView[], expanded: ReadonlySet<string>, opts: MapOptions = {}): MapGraph {
  const itemByKey = new Map<string, StructureItemView>()
  for (const item of items) if (item.kind !== "link") itemByKey.set(item.key, item)

  const leaves = new Map<string, MapLeaf>()
  const wireNodes = new Map<string, WireNode>()
  for (const node of wire?.nodes ?? []) wireNodes.set(node.key, node)
  for (const app of wire?.apps ?? []) if (!wireNodes.has(app.key)) wireNodes.set(app.key, { key: app.key, kind: "app", label: app.name })

  for (const node of wireNodes.values()) {
    const item = itemByKey.get(node.key)
    if (CODE_KINDS.has(node.kind) && !item) continue
    leaves.set(node.key, leafOf(node, item, node.kind, node.key))
  }
  for (const item of itemByKey.values()) {
    if (leaves.has(item.key)) continue
    leaves.set(item.key, leafOf(wireNodes.get(item.key) ?? null, item, item.kind as MapNodeKind, item.key))
  }

  // Edges: code edges first, then plan link items that code does not already show
  interface Raw { from: string; to: string; relation: MapRelationId; planned: boolean; count: number; likely?: boolean }
  const raw: Raw[] = []
  const seen = new Set<string>()
  for (const e of wire?.edges ?? []) {
    if (!leaves.has(e.from) || !leaves.has(e.to) || e.from === e.to) continue
    seen.add(`${e.from}\u0000${e.to}\u0000${e.relation}`)
    raw.push({ from: e.from, to: e.to, relation: e.relation, planned: false, count: e.count })
  }
  for (const item of items) {
    if (item.kind !== "link") continue
    const { from, to, relation } = item.details
    // Foreign keys between tables belong to the data view; the map shows who uses what
    if (relation === "references") continue
    if (!from || !to || !relation || from === to || !leaves.has(from) || !leaves.has(to)) continue
    const k = `${from}\u0000${to}\u0000${relation}`
    if (seen.has(k)) continue
    seen.add(k)
    raw.push({ from, to, relation, planned: shownStatus(item.status) === "planned", count: 1, likely: item.likely })
  }

  // Overview: code files are folded away. An endpoint is linked straight to the data and services its code reaches
  // through any chain of files (a write beats a read), so the picture says who touches what, not which file does.
  if (opts.viaModules) {
    const isModule = (k: string) => leaves.get(k)?.kind === "module"
    const out = new Map<string, Raw[]>()
    for (const e of raw) { if (!out.has(e.from)) out.set(e.from, []); out.get(e.from)!.push(e) }
    const derived: Raw[] = []
    for (const [key, leaf] of leaves) {
      if (leaf.kind !== "endpoint") continue
      const found = new Map<string, Raw>()
      const seenModules = new Set<string>()
      const queue = [key]
      for (let i = 0; i < queue.length; i++) {
        for (const e of out.get(queue[i]!) ?? []) {
          if (isModule(e.to)) { if (!seenModules.has(e.to)) { seenModules.add(e.to); queue.push(e.to) }; continue }
          if (isModule(e.from) || e.from === key) {
            const prev = found.get(e.to)
            if (!prev || (e.relation === "writes" && prev.relation !== "writes")) found.set(e.to, { from: key, to: e.to, relation: e.relation, planned: e.planned, count: 1 })
          }
        }
      }
      derived.push(...found.values())
    }
    const kept = raw.filter((e) => !isModule(e.from) && !isModule(e.to) && leaves.get(e.from)?.kind !== "endpoint")
    raw.length = 0
    raw.push(...kept, ...derived.filter((d) => !kept.some((k) => k.from === d.from && k.to === d.to)))
    for (const [k, l] of [...leaves]) if (l.kind === "module") leaves.delete(k)
  }

  // Modules and apps only matter through their edges
  const touched = new Set<string>()
  for (const e of raw) { touched.add(e.from); touched.add(e.to) }
  for (const [key, leaf] of [...leaves]) if ((leaf.kind === "module" || leaf.kind === "app") && !touched.has(key)) leaves.delete(key)

  // The project's own services: a leaf sits in the unit of its item; a code file in the unit whose folder holds it.
  // Outside services and client apps never go inside a container.
  const unitList = opts.units ?? []
  const unitKeys = new Set(unitList.map((u) => u.key))
  if (unitList.length > 0) {
    for (const [key, leaf] of leaves) {
      if (leaf.kind === "service" || leaf.kind === "app") continue
      let unit = itemByKey.get(key)?.unit ?? null
      if (!unit && leaf.kind === "module") {
        const node = wireNodes.get(key)
        unit = unitOfPath(node?.file ?? node?.group ?? "", unitList)
      }
      if (unit && unitKeys.has(unit)) leaf.unit = unit
    }
  }

  // Groups: endpoints by resource, modules by directory, each inside its own service; one-member groups are not groups
  // A large map also folds the loose tables into one «Данные» group per service, and what stands outside (services,
  // queues) into one group each: sixty outside services are one tile until asked for
  const large = leaves.size > LARGE_MAP
  const endpointLabels = resourceLabels([...leaves].filter(([, l]) => l.kind === "endpoint").map(([k]) => k).flatMap((k) => { const r = itemByKey.get(k)?.resource ?? wireNodes.get(k)?.group; return r ? [r] : [] }))
  const endpointLabel = (r: string) => endpointLabels.get(r) ?? r
  const groupMembers = new Map<string, { kind: MapGroup["kind"]; label: string; members: string[]; unit: string | null }>()
  for (const [key, leaf] of leaves) {
    let gid: string | null = null
    let label = ""
    const scope = leaf.unit ? `${leaf.unit}/` : ""
    if (leaf.kind === "endpoint") {
      const resource = itemByKey.get(key)?.resource ?? wireNodes.get(key)?.group ?? null
      if (resource) { gid = `group:endpoint:${scope}${resource}`; label = endpointLabel(resource) }
      else if (large) {
        // a large map keeps no loose endpoints: files the site serves fold into one group, the rest into «Прочее»
        // (the label is empty: the view names these two from the language pack, by their id)
        const item = itemByKey.get(key)
        gid = `group:endpoint:${scope}${item && isStaticFileRoute(item) ? "~files" : "~misc"}`
      }
    } else if (leaf.kind === "module") {
      const dir = wireNodes.get(key)?.group
      if (dir) { gid = `group:module:${scope}${dir}`; label = lastSegments(dir) }
    } else if (leaf.kind === "table" && large) {
      gid = `group:table:${scope}data`
    } else if ((leaf.kind === "service" || leaf.kind === "queue") && large) {
      gid = `group:${leaf.kind}:${scope}all`
    }
    if (!gid) continue
    const entry = groupMembers.get(gid)
    if (entry) entry.members.push(key)
    else groupMembers.set(gid, { kind: leaf.kind as MapGroup["kind"], label, members: [key], unit: leaf.unit })
  }
  // A large map keeps no group of one action either: a page of the site goes to «Страницы сайта», a file to the
  // files, anything else to «Прочее», each inside its own service
  if (large) {
    for (const [id, g] of [...groupMembers]) {
      if (g.kind !== "endpoint" || g.members.length !== 1 || /~(files|pages|misc)$/.test(id)) continue
      const key = g.members[0]!
      const item = itemByKey.get(key)
      const scope = g.unit ? `${g.unit}/` : ""
      const bucket = `group:endpoint:${scope}${item && isStaticFileRoute(item) ? "~files" : item && isPageRoute(item) ? "~pages" : "~misc"}`
      groupMembers.delete(id)
      const entry = groupMembers.get(bucket)
      if (entry) entry.members.push(key)
      else groupMembers.set(bucket, { kind: "endpoint", label: "", members: [key], unit: g.unit })
    }
  }
  const groups: MapGroup[] = []
  for (const [id, g] of groupMembers) {
    if (g.members.length < 2) continue
    for (const m of g.members) leaves.get(m)!.group = id
    groups.push({ id, kind: g.kind, label: g.label, members: g.members, status: worstStatus(g.members.map((m) => leaves.get(m)!.status)), unit: g.unit })
  }

  // A unit whose pieces were all filtered away is left out; one that has nothing at all (not recognised, only planned) stays as a box
  const units: MapUnit[] = []
  if (unitList.length > 0) {
    const members = new Map<string, string[]>()
    for (const [key, leaf] of leaves) {
      if (!leaf.unit) continue
      const list = members.get(leaf.unit)
      if (list) list.push(key)
      else members.set(leaf.unit, [key])
    }
    for (const u of unitList) {
      const list = members.get(u.key) ?? []
      if (list.length === 0 && u.counts.endpoints + u.counts.tables + u.counts.queues > 0) continue
      units.push({ id: unitNodeId(u.key), key: u.key, name: u.name, members: list, status: worstStatus(list.map((m) => leaves.get(m)!.status)), planned: u.source === "plan", recognised: u.recognised })
    }
  }
  const unitIds = new Set(units.map((u) => u.id))

  // Links between services that no drawn edge already tells (same pair, same kind of link)
  if (units.length > 0) {
    const told = new Set<string>()
    for (const e of raw) {
      const a = leaves.get(e.from)?.unit
      const b = leaves.get(e.to)?.unit
      if (a && b && a !== b && e.relation !== "requests") told.add(`${a}\u0000${b}\u0000${UNIT_LINK_KIND[e.relation]}`)
    }
    for (const u of unitList) {
      for (const l of u.links) {
        if (l.to === u.key || !unitIds.has(unitNodeId(u.key)) || !unitIds.has(unitNodeId(l.to))) continue
        if (told.has(`${u.key}\u0000${l.to}\u0000${UNIT_LINK_KIND[l.relation]}`)) continue
        raw.push({ from: unitNodeId(u.key), to: unitNodeId(l.to), relation: l.relation, planned: false, count: l.count, likely: l.likely })
      }
    }
  }

  const openOf = (expandedIds: ReadonlySet<string>) => new Set([...groups, ...units].filter((g) => expandedIds.has(g.id)).map((g) => g.id))
  let open = openOf(expanded)
  const countDisplayed = (o: ReadonlySet<string>) => {
    let n = units.length
    for (const g of groups) {
      if (g.unit && !o.has(unitNodeId(g.unit))) continue
      n += o.has(g.id) ? 1 + g.members.length : 1
    }
    for (const leaf of leaves.values()) if (!leaf.group && !(leaf.unit && !o.has(unitNodeId(leaf.unit)))) n += 1
    return n
  }
  const tooMany = countDisplayed(open) > MAX_DISPLAYED
  if (tooMany) open = new Set()

  const groupById = new Map(groups.map((g) => [g.id, g]))
  const nodes: DisplayNode[] = []
  // Services first, in their own order, so that an empty one still shows
  const unitNodes = new Map<string, DisplayNode>()
  for (const unit of units) {
    const isOpen = open.has(unit.id) && unit.members.length > 0
    const node: DisplayNode = { id: unit.id, type: "unit", unit, collapsed: !isOpen, children: isOpen ? [] : undefined }
    nodes.push(node)
    unitNodes.set(unit.id, node)
  }
  const emittedGroups = new Set<string>()
  for (const [key, leaf] of leaves) {
    const unitNode = leaf.unit ? unitNodes.get(unitNodeId(leaf.unit)) : undefined
    if (unitNode?.collapsed) continue
    if (!leaf.group) {
      nodes.push({ id: key, type: "leaf", leaf, parent: unitNode?.id })
      unitNode?.children!.push(key)
      continue
    }
    const group = groupById.get(leaf.group)!
    if (!emittedGroups.has(group.id)) {
      emittedGroups.add(group.id)
      const isOpen = open.has(group.id)
      nodes.push({ id: group.id, type: "group", group, collapsed: !isOpen, children: isOpen ? [...group.members] : undefined, parent: unitNode?.id })
      unitNode?.children!.push(group.id)
    }
    if (open.has(group.id)) nodes.push({ id: key, type: "leaf", leaf, parent: group.id })
  }

  // The node that stands for a leaf: its folded service, else its folded group, else itself
  const shown = (key: string) => {
    const leaf = leaves.get(key)
    if (!leaf) return key
    if (leaf.unit && unitNodes.get(unitNodeId(leaf.unit))?.collapsed) return unitNodeId(leaf.unit)
    return leaf.group && !open.has(leaf.group) ? leaf.group : key
  }
  const merged = new Map<string, { from: string; to: string; relations: MapRelationId[]; count: number; planned: boolean; likely: boolean }>()
  for (const e of raw) {
    const from = shown(e.from)
    const to = shown(e.to)
    if (from === to) continue
    const k = `${from}\u0000${to}`
    const entry = merged.get(k)
    if (entry) {
      entry.relations.push(e.relation)
      entry.count += e.count
      entry.planned = entry.planned && e.planned
      entry.likely = entry.likely && !!e.likely
    } else merged.set(k, { from, to, relations: [e.relation], count: e.count, planned: e.planned, likely: !!e.likely })
  }
  const edges: DisplayEdge[] = [...merged.values()].map((m) => ({ id: `${m.from}>${m.to}`, from: m.from, to: m.to, relations: sortRelations(m.relations), count: m.count, planned: m.planned, likely: m.likely }))
  return { nodes, edges, groups, units, leaves, tooMany, large }
}

/**
 * The containers that start open: all of them for a small structure, none otherwise. A big structure of several
 * services keeps the services open over their folded groups while that still reads; a single service shown (the
 * only one picked) is always open: there is nothing else to look at.
 */
export function initialExpanded(wire: MapWire | null | undefined, items: readonly StructureItemView[], opts: MapOptions = {}): Set<string> {
  const graph = buildMapGraph(wire, items, new Set(), opts)
  const leafCount = graph.leaves.size
  if (leafCount <= AUTO_EXPAND_MAX) return new Set([...graph.groups, ...graph.units].map((g) => g.id))
  if (graph.units.length === 0) return new Set()
  const unitsOpen = new Set(graph.units.map((u) => u.id))
  if (graph.units.length === 1) return unitsOpen
  return buildMapGraph(wire, items, unitsOpen, opts).nodes.length <= UNITS_OPEN_MAX ? unitsOpen : new Set()
}

// The graph algorithms are the canvas's (canvas/graph.ts); the map names the order of its relations and the plan of its grid.
export { DENSE_EDGES, focusClosure, focusStarts, isBusy, isDense, MAX_CARD_LINES }

/** One drawn line of a busy map: every link between two neighbours, as one. */
export type MapBundle = Bundle<MapRelationId>

export const bundleEdges = (graph: Pick<MapGraph, "nodes" | "edges">): MapBundle[] => bundleGraphEdges(graph, RELATION_ORDER)
export const linesOf = (graph: Pick<MapGraph, "nodes" | "edges">, starts: readonly string[], max = MAX_CARD_LINES): MapBundle[] => linesOfGraph(graph, starts, max, RELATION_ORDER)

/**
 * The grid of a busy map: who asks stands to the left (client apps, then the services and the parts with their
 * actions), what is asked to the right (data, outside services, queues). Services first, then the named parts by
 * name, the leftovers («Страницы сайта», files, «Прочее») last; the members of a part keep their order.
 */
export function gridSpecOf(graph: Pick<MapGraph, "nodes">, w = 210, h = 46): GridSpecNode[] {
  const kindOf = (n: DisplayNode) => (n.type === "leaf" ? n.leaf!.kind : n.type === "group" ? n.group!.kind : "unit")
  return gridSpecOfGraph(graph, {
    band: (n) => { const k = kindOf(n); return k === "app" ? 0 : k === "table" || k === "service" || k === "queue" ? 2 : 1 },
    rank: (n) => (n.type === "unit" ? 0 : n.type === "group" ? (n.group!.label === "" ? 2 : 1) : 3),
    label: (n) => (n.type === "group" ? n.group!.label : null),
  }, w, h)
}

/** Displayed nodes that stand for the endpoints of a process (a collapsed group or service stands for its members). */
export function processStarts(graph: MapGraph, endpointKeys: readonly string[]): string[] {
  const ids = new Set<string>()
  for (const key of endpointKeys) {
    const leaf = graph.leaves.get(key)
    if (!leaf) continue
    const unit = leaf.unit ? graph.nodes.find((n) => n.id === unitNodeId(leaf.unit!) && n.collapsed) : undefined
    const node = unit ?? graph.nodes.find((n) => n.id === leaf.group && n.collapsed)
    ids.add(node ? node.id : key)
  }
  return [...ids]
}
