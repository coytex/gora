/**
 * The «Связи» layer of the Схема (Blueprint) tab: screen → request → table, derived and never typed by hand. Pure (no node, no
 * electron, no React) so the server fills it, the tab reads it and the tests run it on fixtures.
 *
 * What it is made of:
 *   screens   from the design model: a data read (`reads`) or a changing action (`calls`) of a screen points at a request;
 *   requests  from the server structure: the endpoints of the code and of the server plan, with the cards that are only
 *             proposed; a request that a screen binds and the structure does not know stays in the list as unknown;
 *   tables    from the request's read and write steps that Structure already knows (links and flows): a screen→table
 *             link is computed screen→request→table, there is no list of such links anywhere.
 * Edges say «читает» (reads), «вызывает» (calls) and «пишет» (writes). A binding that is declared as planned is a weak (dotted)
 * edge; the planned request has a card in the server layer to jump to (`serverKey`).
 *
 * Three kinds of hole, the questions the layer answers: an action that is not bound (nothing for it to call, to open or to say),
 * a request no screen uses, a request a screen binds that is in neither the server plan nor the code. The code scan (design.scan)
 * only adds what it knows (which bindings the client code confirms, drift); an empty scan changes nothing else.
 */
import { canonicalEndpointRef, parseDesignKey, actionKey, type ActionKind, type DesignScreen } from "./design"
import { isActionBound } from "./design-checks"
import { baseKey, endpointSuffixMatch } from "./structure"

// ---- vocabulary ----
export const LINK_NODE_KINDS = ["screen", "request", "table"] as const
export type LinkNodeKind = (typeof LINK_NODE_KINDS)[number]
/** What an edge says: a screen reads a request's data, an action calls it, a request reads or writes a table. */
export const LINK_EDGE_RELATIONS = ["reads", "calls", "writes"] as const
export type LinkEdgeRelation = (typeof LINK_EDGE_RELATIONS)[number]
export const HOLE_KINDS = ["action-unbound", "request-unused", "request-unknown"] as const
export type HoleKind = (typeof HOLE_KINDS)[number]

/** The limits of the layer: what the design allows (400 screens) and what the structure keeps (600 requests are a normal big project). */
export const LINKS_LIMITS = { screens: 400, requests: 600, tables: 400, edges: 6000 } as const

export const linkNodeKind = (key: string): LinkNodeKind | null =>
  key.startsWith("screen:") ? "screen" : key.startsWith("endpoint:") ? "request" : key.startsWith("table:") ? "table" : null

// ---- input ----
export type LinksScreenIn = Pick<DesignScreen, "key" | "route" | "actions" | "data"> & { name?: string }
export interface LinksRequestIn {
  /** The structure's key ("endpoint:GET /api/orders/{}", scoped by the service in a multi-service project). */
  key: string
  method: string
  /** The path as the code or the plan writes it. */
  path: string
  unit?: string | null
  /** The resource (group) the structure put it in. */
  group?: string | null
  /** The structure's card key to jump to; default: `key`. */
  serverKey?: string | null
  inCode: boolean
  /** The server plan has a card for it (approved or proposed). */
  inPlan: boolean
  planState: "approved" | "proposed" | null
}
export interface LinksTableIn { key: string; name: string; unit?: string | null; serverKey?: string | null; inCode: boolean; inPlan: boolean }
export interface LinksTableLinkIn { request: string; table: string; relation: "reads" | "writes"; planned: boolean }
export interface LinksScanIn {
  /** False for the empty scan (nothing has been read yet): nothing of it is shown. */
  present: boolean
  bindings: ReadonlyArray<{ screen: string; endpoint: string; matched: number; unmatched: number }>
  drift: ReadonlyArray<{ status: string; subject: string }>
}
export interface DesignLinksInput {
  screens: readonly LinksScreenIn[]
  requests: readonly LinksRequestIn[]
  tables: readonly LinksTableIn[]
  tableLinks: readonly LinksTableLinkIn[]
  scan?: LinksScanIn
  /** The server structure has been read (a plan or code exists); default true. Unread, a request cannot be judged unknown or unused. */
  serverRead?: boolean
  /** The request key a design endpoint reference stands for (the structure's own resolution); default: `defaultResolver`. */
  resolve?: (canonicalRef: string) => string | null
}

// ---- output (plain data: it crosses tRPC) ----
export interface LinkAction {
  id: string
  key: string
  label: string
  kind: ActionKind
  /** The request it calls (a mutate action), null otherwise. */
  request: string | null
  planned: boolean
  /** Nothing for it to call, open or say (the `action.binding` rule). */
  unbound: boolean
  /** The screen it opens (a navigate action). */
  to?: string
  localReason?: string
}
export interface LinkDataRead { id: string; request: string; planned: boolean }
export interface LinkScreen {
  key: string
  name: string
  route: string
  app: string
  /** The first static segment of the route ("" for the root): the screens of a section stand in one group. */
  section: string
  actions: LinkAction[]
  reads: LinkDataRead[]
  requests: string[]
  tables: string[]
  /** The code scan's drift statuses of this screen. */
  drift: string[]
}
export interface LinkRequest {
  key: string
  method: string
  path: string
  /** "GET /orders" */
  label: string
  unit: string | null
  group: string
  /** The card in the server layer; null when the structure has none. */
  serverKey: string | null
  /** The structure knows it (code or plan). */
  known: boolean
  inCode: boolean
  inPlan: boolean
  planState: "approved" | "proposed" | null
  /** Some screen binds it as planned. */
  boundPlanned: boolean
  screens: string[]
  tables: string[]
  /** Places in the client code that call it for the screens that bind it; null with no scan. */
  codeCalls: number | null
  drift: string[]
}
export interface LinkTable { key: string; name: string; unit: string | null; serverKey: string | null; inCode: boolean; inPlan: boolean; requests: string[]; screens: string[] }
export interface LinkEdge {
  id: string
  from: string
  to: string
  relation: LinkEdgeRelation
  /** Every binding behind it is declared as planned (a screen→request edge), or the link exists in the plan only (a request→table edge). */
  planned: boolean
  /** The data reads (`data:id`) and actions (action keys) that make this edge: for a screen→request edge. */
  via: string[]
  /** The client code makes this call (scan); undefined without a scan. */
  confirmed?: boolean
}
export interface LinkHole {
  id: string
  kind: HoleKind
  /** The node the hole is on: the screen (with `action`), or the request. */
  subject: string
  screen?: string
  action?: string
  /** The screens bound to an unknown request. */
  screens?: string[]
}
export interface DesignLinksWire {
  screens: LinkScreen[]
  requests: LinkRequest[]
  tables: LinkTable[]
  edges: LinkEdge[]
  holes: LinkHole[]
  counts: LinksCounts
  /** The code has been scanned: what the scan adds is real, not absent. */
  scanPresent: boolean
  /** The server structure was read; false: the request holes are not judged. */
  serverRead: boolean
  /** Some part was cut at LINKS_LIMITS. */
  truncated: boolean
}
export interface LinksCounts {
  screens: number
  requests: number
  tables: number
  /** screen→request pairs. */
  links: number
  actions: number
  boundActions: number
  holes: Record<HoleKind, number> & { total: number }
}

export const emptyLinks = (): DesignLinksWire => ({
  screens: [], requests: [], tables: [], edges: [], holes: [], scanPresent: false, serverRead: true, truncated: false,
  counts: { screens: 0, requests: 0, tables: 0, links: 0, actions: 0, boundActions: 0, holes: { "action-unbound": 0, "request-unused": 0, "request-unknown": 0, total: 0 } },
})

// ---- small helpers ----
const STATIC_SEG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
/** "/orders/:id" → "orders"; "/" and "/:slug" → "". */
export function sectionOfRoute(route: string): string {
  const first = route.split("/").filter(Boolean)[0]
  return first && STATIC_SEG.test(first) ? first.toLowerCase() : ""
}
/** "/api/v1/orders/{}/cancel" → "orders": the first segment that is not an api or version prefix. */
export function resourceOfPath(path: string): string {
  const segs = path.split("/").filter(Boolean)
  for (const seg of segs) {
    if (/^(api|rest|rpc|trpc|graphql|v\d+)$/i.test(seg)) continue
    return STATIC_SEG.test(seg) ? seg.toLowerCase() : ""
  }
  return ""
}
const tableNameOf = (key: string): string => key.replace(/^table:(?:[a-z0-9][a-z0-9-]*\/)?/, "") || key
const requestParts = (key: string): { method: string; path: string; unit: string | null } => {
  const p = parseDesignKey(key)
  return p?.kind === "endpoint" ? { method: p.method, path: p.path, unit: p.unit } : { method: "", path: key.replace(/^endpoint:/, ""), unit: null }
}
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/**
 * The request a design endpoint reference stands for among `requests`: the same key, or the same address in one service, or
 * an address the code serves under a prefix. null when none or when two fit (never a guess).
 */
export function defaultResolver(requests: readonly Pick<LinksRequestIn, "key">[]): (canonicalRef: string) => string | null {
  const exact = new Set<string>()
  const byBase = new Map<string, string[]>()
  for (const r of requests) {
    exact.add(r.key)
    const base = baseKey(r.key)
    const list = byBase.get(base)
    if (list) list.push(r.key)
    else byBase.set(base, [r.key])
  }
  const memo = new Map<string, string | null>()
  return (ref) => {
    if (exact.has(ref)) return ref
    if (memo.has(ref)) return memo.get(ref) ?? null
    const same = byBase.get(baseKey(ref))
    let found: string | null = same?.length === 1 ? same[0]! : null
    if (!found && !same) {
      const hits = requests.filter((r) => endpointSuffixMatch(ref, r.key) || endpointSuffixMatch(r.key, ref))
      found = hits.length === 1 ? hits[0]!.key : null
    }
    memo.set(ref, found)
    return found
  }
}

// ---- the model ----
export function buildDesignLinks(input: DesignLinksInput): DesignLinksWire {
  const scan = input.scan?.present ? input.scan : undefined
  let truncated = false
  const cut = <T,>(list: readonly T[], max: number): T[] => { if (list.length > max) truncated = true; return list.slice(0, max) }

  // requests: the structure's, then the ones only a screen names
  const requests = new Map<string, LinkRequest>()
  for (const r of cut(input.requests, LINKS_LIMITS.requests)) {
    const method = r.method.toUpperCase()
    requests.set(r.key, {
      key: r.key, method, path: r.path, label: `${method} ${r.path}`.trim(), unit: r.unit ?? null, group: r.group ?? resourceOfPath(r.path),
      serverKey: r.serverKey === undefined ? r.key : r.serverKey, known: true, inCode: r.inCode, inPlan: r.inPlan, planState: r.planState,
      boundPlanned: false, screens: [], tables: [], codeCalls: scan ? 0 : null, drift: [],
    })
  }
  const resolve = input.resolve ?? defaultResolver(input.requests)
  const targetOf = (ref: string): string => {
    const canon = canonicalEndpointRef(ref) ?? ref
    return resolve(canon) ?? canon
  }
  const need = (key: string): LinkRequest => {
    let r = requests.get(key)
    if (!r) {
      const p = requestParts(key)
      r = {
        key, method: p.method, path: p.path, label: `${p.method} ${p.path}`.trim(), unit: p.unit, group: resourceOfPath(p.path), serverKey: null,
        known: false, inCode: false, inPlan: false, planState: null, boundPlanned: false, screens: [], tables: [], codeCalls: scan ? 0 : null, drift: [],
      }
      requests.set(key, r)
    }
    return r
  }

  // screens and their edges to requests
  const edges = new Map<string, LinkEdge>()
  const edge = (from: string, to: string, relation: LinkEdgeRelation, planned: boolean, via?: string) => {
    const id = `${from}>${relation}>${to}`
    const seen = edges.get(id)
    if (seen) {
      seen.planned = seen.planned && planned
      if (via && !seen.via.includes(via)) seen.via.push(via)
    } else edges.set(id, { id, from, to, relation, planned, via: via ? [via] : [] })
  }
  const screens: LinkScreen[] = cut(input.screens, LINKS_LIMITS.screens).map((s) => {
    const app = /^screen:([^/]+)\//.exec(s.key)?.[1] ?? ""
    const reads: LinkDataRead[] = []
    for (const d of s.data) {
      const request = targetOf(d.reads)
      const planned = d.planned === true
      reads.push({ id: d.id, request, planned })
      edge(s.key, request, "reads", planned, `data:${d.id}`)
    }
    const actions: LinkAction[] = s.actions.map((a) => {
      const key = actionKey(s.key, a.id)
      const request = a.kind === "mutate" && a.calls?.trim() ? targetOf(a.calls) : null
      const planned = a.kind === "mutate" && a.planned === true
      if (request) edge(s.key, request, "calls", planned, key)
      return {
        id: a.id, key, label: a.label?.trim() || a.id, kind: a.kind, request, planned, unbound: !isActionBound(a),
        ...(a.kind === "navigate" && a.to ? { to: a.to } : {}), ...(a.kind === "local" && a.localReason ? { localReason: a.localReason } : {}),
      }
    })
    return { key: s.key, name: s.name?.trim() || s.key.replace(/^screen:[^/]+\//, ""), route: s.route, app, section: sectionOfRoute(s.route), actions, reads, requests: [], tables: [], drift: [] }
  })
  const screenByKey = new Map(screens.map((s) => [s.key, s]))
  for (const e of edges.values()) {
    const r = need(e.to)
    if (!r.screens.includes(e.from)) r.screens.push(e.from)
    if (e.planned) r.boundPlanned = true
  }
  for (const s of screens) {
    for (const r of [...s.reads.map((d) => d.request), ...s.actions.flatMap((a) => (a.request ? [a.request] : []))]) if (!s.requests.includes(r)) s.requests.push(r)
  }

  // tables, through the request's reads and writes
  const tables = new Map<string, LinkTable>()
  for (const t of cut(input.tables, LINKS_LIMITS.tables)) {
    tables.set(t.key, { key: t.key, name: t.name, unit: t.unit ?? null, serverKey: t.serverKey === undefined ? t.key : t.serverKey, inCode: t.inCode, inPlan: t.inPlan, requests: [], screens: [] })
  }
  for (const l of input.tableLinks) {
    const r = requests.get(l.request)
    if (!r) continue
    let t = tables.get(l.table)
    if (!t) {
      if (tables.size >= LINKS_LIMITS.tables) { truncated = true; continue }
      t = { key: l.table, name: tableNameOf(l.table), unit: null, serverKey: null, inCode: !l.planned, inPlan: l.planned, requests: [], screens: [] }
      tables.set(l.table, t)
    }
    edge(l.request, l.table, l.relation, l.planned)
    if (!r.tables.includes(t.key)) r.tables.push(t.key)
    if (!t.requests.includes(r.key)) t.requests.push(r.key)
  }
  for (const s of screens) {
    for (const rk of s.requests) {
      for (const tk of requests.get(rk)?.tables ?? []) {
        if (!s.tables.includes(tk)) s.tables.push(tk)
        const t = tables.get(tk)!
        if (!t.screens.includes(s.key)) t.screens.push(s.key)
      }
    }
  }

  // what the code scan knows
  if (scan) {
    for (const b of scan.bindings) {
      const s = screenByKey.get(b.screen)
      if (!s) continue
      const request = targetOf(b.endpoint)
      const r = requests.get(request)
      if (r && s.requests.includes(request)) r.codeCalls = (r.codeCalls ?? 0) + b.matched
      // what the scan read of this screen's code: a call it found confirms the binding, a binding it read no call for is unconfirmed
      for (const relation of ["reads", "calls"] as const) {
        const e = edges.get(`${s.key}>${relation}>${request}`)
        if (e) e.confirmed = (e.confirmed ?? false) || b.matched > 0
      }
    }
    for (const d of scan.drift) {
      const bound = screenByKey.get(d.subject) ?? screenByKey.get(d.subject.replace(/@.*$/, ""))
      const target = bound ? null : requests.get(targetOf(d.subject))
      const list = bound ? bound.drift : target?.drift
      if (list && !list.includes(d.status)) list.push(d.status)
    }
  }

  // holes
  const holes: LinkHole[] = []
  const serverRead = input.serverRead !== false
  for (const s of screens) {
    for (const a of s.actions) if (a.unbound) holes.push({ id: `hole:action-unbound:${a.key}`, kind: "action-unbound", subject: s.key, screen: s.key, action: a.id })
  }
  for (const r of serverRead ? requests.values() : []) {
    if (!r.known && r.screens.length > 0) holes.push({ id: `hole:request-unknown:${r.key}`, kind: "request-unknown", subject: r.key, screens: [...r.screens] })
    else if (r.known && r.screens.length === 0 && screens.length > 0) holes.push({ id: `hole:request-unused:${r.key}`, kind: "request-unused", subject: r.key })
  }

  const edgeList = cut([...edges.values()], LINKS_LIMITS.edges)
  screens.sort((a, b) => cmp(a.app, b.app) || cmp(a.section, b.section) || cmp(a.route, b.route) || cmp(a.key, b.key))
  const requestList = [...requests.values()].sort((a, b) => cmp(a.group, b.group) || cmp(a.path, b.path) || cmp(a.method, b.method) || cmp(a.key, b.key))
  const tableList = [...tables.values()].sort((a, b) => cmp(a.name, b.name) || cmp(a.key, b.key))
  for (const s of screens) { s.requests.sort(); s.tables.sort() }
  for (const r of requestList) { r.screens.sort(); r.tables.sort() }
  for (const t of tableList) { t.requests.sort(); t.screens.sort() }
  holes.sort((a, b) => cmp(a.kind, b.kind) || cmp(a.id, b.id))

  const holeCounts = { "action-unbound": 0, "request-unused": 0, "request-unknown": 0, total: holes.length }
  for (const h of holes) holeCounts[h.kind] += 1
  const actions = screens.flatMap((s) => s.actions)
  return {
    screens, requests: requestList, tables: tableList, edges: edgeList, holes, scanPresent: !!scan, serverRead, truncated,
    counts: {
      screens: screens.length, requests: requestList.length, tables: tableList.length,
      links: edgeList.filter((e) => e.relation !== "writes" && linkNodeKind(e.from) === "screen").length,
      actions: actions.length, boundActions: actions.filter((a) => !a.unbound).length, holes: holeCounts,
    },
  }
}

// ---- reading it: the index, the selection, the filters ----
export interface LinksIndex {
  wire: DesignLinksWire
  screens: ReadonlyMap<string, LinkScreen>
  requests: ReadonlyMap<string, LinkRequest>
  tables: ReadonlyMap<string, LinkTable>
  out: ReadonlyMap<string, readonly LinkEdge[]>
  inn: ReadonlyMap<string, readonly LinkEdge[]>
  holesOn: ReadonlyMap<string, readonly LinkHole[]>
}

export function indexLinks(wire: DesignLinksWire): LinksIndex {
  const out = new Map<string, LinkEdge[]>()
  const inn = new Map<string, LinkEdge[]>()
  const push = (m: Map<string, LinkEdge[]>, k: string, e: LinkEdge) => { const l = m.get(k); if (l) l.push(e); else m.set(k, [e]) }
  for (const e of wire.edges) { push(out, e.from, e); push(inn, e.to, e) }
  const holesOn = new Map<string, LinkHole[]>()
  const hole = (k: string, h: LinkHole) => { const l = holesOn.get(k); if (l) l.push(h); else holesOn.set(k, [h]) }
  for (const h of wire.holes) {
    hole(h.subject, h)
    for (const s of h.screens ?? []) hole(s, h)
  }
  return {
    wire, out, inn, holesOn,
    screens: new Map(wire.screens.map((s) => [s.key, s])),
    requests: new Map(wire.requests.map((r) => [r.key, r])),
    tables: new Map(wire.tables.map((t) => [t.key, t])),
  }
}

export interface LinksSelection {
  key: string
  kind: LinkNodeKind
  /** The edges to draw: all of the picked node's, and the ones that continue to the far side (a screen's requests go on to their tables). */
  edges: LinkEdge[]
  /** What the canvas lights: the node, and the far ends that are two steps away (the canvas draws the links of everything listed). */
  focus: string[]
}

/**
 * Select a node: a screen shows its requests and the tables behind them, a request its screens and tables, a table its requests
 * and the screens behind them. null for a key that is not a node of the layer.
 */
export function selectionOf(index: LinksIndex, key: string): LinksSelection | null {
  const kind = linkNodeKind(key)
  if (!kind) return null
  const exists = kind === "screen" ? index.screens.has(key) : kind === "request" ? index.requests.has(key) : index.tables.has(key)
  if (!exists) return null
  const edges = new Map<string, LinkEdge>()
  const take = (list: readonly LinkEdge[] | undefined) => { for (const e of list ?? []) edges.set(e.id, e) }
  const focus = new Set<string>([key])
  if (kind === "request") {
    take(index.inn.get(key))
    take(index.out.get(key))
  } else if (kind === "screen") {
    for (const e of index.out.get(key) ?? []) {
      edges.set(e.id, e)
      take(index.out.get(e.to))
    }
    for (const e of edges.values()) if (e.from !== key) focus.add(e.to)
  } else {
    for (const e of index.inn.get(key) ?? []) {
      edges.set(e.id, e)
      take(index.inn.get(e.from))
    }
    for (const e of edges.values()) if (e.to !== key) focus.add(e.from)
  }
  return { key, kind, edges: [...edges.values()], focus: [...focus] }
}

/** The nodes of the three columns one step from `key` (what a detail panel lists and the arrow keys follow). */
export function neighboursOf(index: LinksIndex, key: string): { screens: string[]; requests: string[]; tables: string[] } {
  const near = { screens: new Set<string>(), requests: new Set<string>(), tables: new Set<string>() }
  const kind = linkNodeKind(key)
  for (const e of index.inn.get(key) ?? []) (kind === "table" ? near.requests : near.screens).add(e.from)
  for (const e of index.out.get(key) ?? []) (kind === "screen" ? near.requests : near.tables).add(e.to)
  return { screens: [...near.screens].sort(), requests: [...near.requests].sort(), tables: [...near.tables].sort() }
}

export type LinksHoleFilter = HoleKind | "any" | null
export interface LinksFilter { holes: LinksHoleFilter; query: string }
export const NO_FILTER: LinksFilter = { holes: null, query: "" }
export const isFiltered = (f: LinksFilter): boolean => f.holes !== null || f.query.trim() !== ""

/** The words a node is found by: its title and address. */
function haystackOf(index: LinksIndex, key: string): string {
  const s = index.screens.get(key)
  if (s) return `${s.name} ${s.route} ${s.key} ${s.actions.map((a) => a.label).join(" ")}`.toLowerCase()
  const r = index.requests.get(key)
  if (r) return `${r.label} ${r.group}`.toLowerCase()
  const t = index.tables.get(key)
  return t ? `${t.name} ${t.key}`.toLowerCase() : ""
}

/**
 * The nodes a filter leaves on the canvas: the ones with a hole of the picked kind (an unknown request with the screens that bind
 * it), and the ones the search finds. null: nothing is filtered, every node stays.
 */
export function visibleNodes(index: LinksIndex, filter: LinksFilter): Set<string> | null {
  if (!isFiltered(filter)) return null
  let keep: Set<string> | null = null
  if (filter.holes !== null) {
    keep = new Set()
    for (const h of index.wire.holes) {
      if (filter.holes !== "any" && h.kind !== filter.holes) continue
      keep.add(h.subject)
      for (const s of h.screens ?? []) keep.add(s)
    }
  }
  const words = filter.query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length) {
    const found = new Set<string>()
    for (const key of [...index.screens.keys(), ...index.requests.keys(), ...index.tables.keys()]) {
      if (keep && !keep.has(key)) continue
      const text = haystackOf(index, key)
      if (words.every((w) => text.includes(w))) found.add(key)
    }
    keep = found
  }
  return keep ?? new Set()
}

/** The holes on a node (an unknown request's holes are also on the screens that bind it). */
export const holesOn = (index: LinksIndex, key: string): readonly LinkHole[] => index.holesOn.get(key) ?? []

export interface LinkColumns { screens: readonly string[]; requests: readonly string[]; tables: readonly string[] }
export type LinkMove = "up" | "down" | "left" | "right" | "first" | "last"

/**
 * Keyboard navigation over the nodes that are on the canvas, in the order of their columns: up and down walk a column, right goes
 * to the column of what the node asks (its first neighbour there, else the top of the column), left to the column of who asks.
 * Nothing picked yet: any key starts at the top of the screens (or the requests when there are no screens).
 */
export function moveSelection(index: LinksIndex, columns: LinkColumns, from: string | null, move: LinkMove): string | null {
  const cols = [columns.screens, columns.requests, columns.tables]
  const all = cols.flat()
  if (all.length === 0) return null
  const col = from === null ? -1 : cols.findIndex((c) => c.includes(from))
  if (from === null || col < 0) return move === "last" ? all[all.length - 1]! : (cols.find((c) => c.length > 0)?.[0] ?? null)
  const list = cols[col]!
  const at = list.indexOf(from)
  if (move === "first") return list[0]!
  if (move === "last") return list[list.length - 1]!
  if (move === "up") return list[Math.max(0, at - 1)]!
  if (move === "down") return list[Math.min(list.length - 1, at + 1)]!
  const step = move === "right" ? 1 : -1
  for (let c = col + step; c >= 0 && c < cols.length; c += step) {
    if (cols[c]!.length === 0) continue
    const near = neighboursOf(index, from)
    const wanted = new Set(c === 0 ? near.screens : c === 1 ? near.requests : near.tables)
    return cols[c]!.find((k) => wanted.has(k)) ?? cols[c]![0]!
  }
  return from
}

/** The key of the card to open in the server layer for a node; null when the structure has no card for it. */
export function serverCardOf(index: LinksIndex, key: string): string | null {
  return index.requests.get(key)?.serverKey ?? index.tables.get(key)?.serverKey ?? null
}
