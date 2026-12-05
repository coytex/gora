/**
 * The graph algorithms of the canvas: what a busy drawing shows instead of every line (bundles of neighbours, the links of
 * the cards that are looked at), the path focus, and the grid a busy drawing is laid out in. Pure, over the displayed
 * graph: nodes with their open containers, edges between displayed nodes. The server map and the design layers feed it
 * the same two shapes (a node is a card, a group, or a frame such as a service).
 */
import type { GridSpecNode } from "./grid"

/**
 * A displayed node. `type: "leaf"` is a card; `"group"` a container whose inner edges stay out of a busy drawing's
 * bundles (they show when a member is picked); any other type (a service, a section of screens) is a frame. A container
 * has `children` only while it is open; a folded one is a card with no children.
 */
export interface GraphNodeLike {
  id: string
  type: string
  parent?: string
  children?: readonly string[]
}
/** An edge between two displayed nodes: the relations it stands for, how many underlying links, planned and guessed ones. */
export interface GraphEdgeLike {
  id: string
  from: string
  to: string
  relations: readonly string[]
  count: number
  planned: boolean
  likely: boolean
}
/** One drawn line of a busy drawing: every link between two neighbours, as one. */
export interface Bundle<R extends string = string> {
  id: string
  from: string
  to: string
  relations: R[]
  count: number
  planned: boolean
  likely: boolean
  /** Ids of the displayed edges it stands for. */
  members: string[]
}

/** More merged edges than this and the edges stay hidden until a node is hovered. */
export const DENSE_EDGES = 24
/** More links than this at one card and they are drawn to the containers of the other ends, not to every card. */
export const MAX_CARD_LINES = 24

export const isDense = (graph: { edges: readonly unknown[] }): boolean => graph.edges.length > DENSE_EDGES
/**
 * A busy drawing: too big or too linked to draw every line. It is laid out as a grid and shows the links of the card
 * under the pointer only (see linesOf). Stays what it is while groups are opened and folded.
 */
export const isBusy = (graph: { edges: readonly unknown[]; large?: boolean }): boolean => !!graph.large || isDense(graph)

const sortBy = <R extends string>(list: Iterable<R>, order?: readonly R[]): R[] => {
  const unique = [...new Set(list)]
  return order ? unique.sort((a, b) => order.indexOf(a) - order.indexOf(b)) : unique
}

function chainOf(byId: ReadonlyMap<string, GraphNodeLike>, id: string): string[] {
  const out = [id]
  for (let p = byId.get(id)?.parent; p !== undefined && out.length < 8; p = byId.get(p)?.parent) out.push(p)
  return out.reverse()
}

type Merging<R extends string> = Bundle<R> & { said: Set<R> }

/**
 * The lines a busy drawing draws: structure, not every link. Each edge is lifted to the two neighbours under the nearest
 * container both its ends sit in (a part to «Данные» inside a service, a service to what stands outside it), and all
 * the edges between the same two neighbours become one line with their count; it is dashed only when every one of
 * them is planned or a guess. Edges between two members of one open group are left out: they show when a member is
 * picked. Ids keep the `from>to` form of the edges. `order` sorts the relations a line says.
 */
export function bundleEdges<R extends string = string>(graph: { nodes: readonly GraphNodeLike[]; edges: readonly (GraphEdgeLike & { relations: readonly R[] })[] }, order?: readonly R[]): Bundle<R>[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const merged = new Map<string, Merging<R>>()
  for (const e of graph.edges) {
    const a = chainOf(byId, e.from)
    const b = chainOf(byId, e.to)
    let i = 0
    while (i < a.length - 1 && i < b.length - 1 && a[i] === b[i]) i += 1
    const from = a[i]!
    const to = b[i]!
    if (from === to) continue
    if (i > 0 && from === e.from && to === e.to && byId.get(a[i - 1]!)?.type === "group") continue
    const id = `${from}>${to}`
    const entry = merged.get(id)
    if (entry) {
      entry.count += e.count
      entry.planned = entry.planned && e.planned
      entry.likely = entry.likely && e.likely
      for (const r of e.relations) entry.said.add(r)
      entry.members.push(e.id)
    } else merged.set(id, { id, from, to, relations: [], count: e.count, planned: e.planned, likely: e.likely, members: [e.id], said: new Set(e.relations) })
  }
  return [...merged.values()].map(({ said, ...bundle }) => ({ ...bundle, relations: sortBy(said, order) }))
}

/**
 * The lines of the cards that are looked at (a card under the pointer, a picked one, the actions of a process): every
 * displayed link with one end among them. Few: each to the very card at its other end. Many: the other ends are
 * lifted to the outermost container that does not hold the looked-at card, one line per container with the count.
 * Never more than `max` lines; the biggest stay.
 */
export function linesOf<R extends string = string>(graph: { nodes: readonly GraphNodeLike[]; edges: readonly (GraphEdgeLike & { relations: readonly R[] })[] }, starts: readonly string[], max = MAX_CARD_LINES, order?: readonly R[]): Bundle<R>[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const inside = (id: string): string[] => {
    const node = byId.get(id)
    return node && node.type !== "leaf" && node.children ? [id, ...node.children.flatMap(inside)] : [id]
  }
  // what stands for a start on screen: itself (its members' links are drawn from it)
  const startOf = new Map<string, string>()
  for (const s of starts) for (const id of inside(s)) if (!startOf.has(id)) startOf.set(id, s)
  const own = graph.edges.filter((e) => startOf.has(e.from) !== startOf.has(e.to))
  const distinct = new Set(own.map((e) => `${startOf.get(e.from) ?? e.from}>${startOf.get(e.to) ?? e.to}`))
  const lift = distinct.size > max
  const merged = new Map<string, Merging<R>>()
  for (const e of own) {
    const out = startOf.has(e.from)
    const near = startOf.get(out ? e.from : e.to)!
    let far = out ? e.to : e.from
    if (lift) {
      const a = chainOf(byId, near)
      const b = chainOf(byId, far)
      let i = 0
      while (i < a.length - 1 && i < b.length - 1 && a[i] === b[i]) i += 1
      far = b[i]!
    }
    if (far === near) continue
    const from = out ? near : far
    const to = out ? far : near
    const id = `${from}>${to}`
    const entry = merged.get(id)
    if (entry) {
      entry.count += e.count
      entry.planned = entry.planned && e.planned
      entry.likely = entry.likely && e.likely
      for (const r of e.relations) entry.said.add(r)
      entry.members.push(e.id)
    } else merged.set(id, { id, from, to, relations: [], count: e.count, planned: e.planned, likely: e.likely, members: [e.id], said: new Set(e.relations) })
  }
  return [...merged.values()].sort((a, b) => b.count - a.count).slice(0, max).map(({ said, ...bundle }) => ({ ...bundle, relations: sortBy(said, order) }))
}

/** How a busy drawing orders its tiles: the band (column) of a node, its rank inside the band, and the name that orders groups of one rank. */
export interface GridPolicy<N extends GraphNodeLike> {
  band(node: N): number
  rank(node: N): number
  /** Groups of the same rank are ordered by this; null: keep the order they came in. */
  label?(node: N): string | null
}

/**
 * The grid of a busy drawing: the nodes in the order the policy names, each container's members after it in their own
 * order. `sizeOf` gives a node its own size (a card with a thumbnail is taller than a plain one).
 */
export function gridSpecOf<N extends GraphNodeLike>(graph: { nodes: readonly N[] }, policy: GridPolicy<N>, w = 210, h = 46, sizeOf?: (node: N) => { w: number; h: number }): GridSpecNode[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const sorted = (list: N[]) =>
    list
      .map((n, i) => ({ n, i }))
      .sort((a, b) => {
        const la = policy.label?.(a.n) ?? null
        const lb = policy.label?.(b.n) ?? null
        return policy.rank(a.n) - policy.rank(b.n) || (la !== null && lb !== null ? la.localeCompare(lb) : 0) || a.i - b.i
      })
      .map((x) => x.n)
  const spec = (n: N): GridSpecNode => ({ id: n.id, ...(sizeOf?.(n) ?? { w, h }), band: policy.band(n), children: n.children?.length ? sorted(n.children.map((c) => byId.get(c)!)).map(spec) : undefined })
  return sorted(graph.nodes.filter((n) => !n.parent)).map(spec)
}

/** Node ids to start from for a displayed node: an open container stands for everything inside it. */
export function focusStarts(graph: { nodes: readonly GraphNodeLike[] }, id: string): string[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const inside = (nodeId: string): string[] => {
    const node = byId.get(nodeId)
    return node && node.type !== "leaf" && node.children ? node.children.flatMap(inside) : [nodeId]
  }
  return inside(id)
}

/**
 * Path focus: everything downstream of the start nodes (forward closure) and everything upstream of them (backward
 * closure, which reaches the client apps). The edges walked are part of the path.
 */
export function focusClosure(edges: readonly Pick<GraphEdgeLike, "id" | "from" | "to">[], starts: readonly string[]): { nodes: Set<string>; edges: Set<string> } {
  const out = new Map<string, typeof edges[number][]>()
  const inn = new Map<string, typeof edges[number][]>()
  for (const e of edges) {
    if (!out.has(e.from)) out.set(e.from, [])
    out.get(e.from)!.push(e)
    if (!inn.has(e.to)) inn.set(e.to, [])
    inn.get(e.to)!.push(e)
  }
  const nodes = new Set<string>(starts)
  const walked = new Set<string>()
  const walk = (adj: Map<string, typeof edges[number][]>, next: (e: typeof edges[number]) => string) => {
    const seen = new Set<string>(starts)
    const queue = [...starts]
    for (let i = 0; i < queue.length; i++) {
      for (const e of adj.get(queue[i]!) ?? []) {
        walked.add(e.id)
        const n = next(e)
        nodes.add(n)
        if (!seen.has(n)) { seen.add(n); queue.push(n) }
      }
    }
  }
  walk(out, (e) => e.to)
  walk(inn, (e) => e.from)
  return { nodes, edges: walked }
}
