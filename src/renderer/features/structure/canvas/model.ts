/**
 * The neutral model of the canvas: what any layer of the Схема tab hands to `CanvasView` to be drawn. The server map, the
 * screens map and the links layer each build this from their own data; nothing in it knows what a request or a screen is.
 *
 * The model is already the displayed graph: a folded group is listed with no members, and an edge runs between the
 * nodes and groups that are on the drawing (the producer lifts the edges of hidden members to their folded group, or
 * lets `foldCanvas` do it from the full model).
 */
import type { MapPlane } from "./depth"

/** What a card says about its state: a working one shows nothing, a planned one is dashed, one that needs attention is amber. */
export type CanvasStatus = "ok" | "planned" | "attention"
/** `accent` is the brand blue of a highlighted path (a journey), `quiet` a link that must not take the eye. */
export type CanvasTone = "default" | "accent" | "amber" | "quiet"

export interface CanvasNode {
  id: string
  title: string
  /** The small line over the title (the kind, an address, a route). */
  subtitle?: string
  /** Names the card renderer (see kinds.ts); an unknown kind is drawn as a plain card. */
  kind: string
  /** Undefined: nothing is known about it, no dot. */
  status?: CanvasStatus
  /** The id of the open group this node stands in. */
  group?: string
  /** A short text on the card (a count, a state). */
  badge?: string
  /** An image for a card that shows one (a screen); the renderer of its kind decides how. */
  thumbnail?: string
  tooltip?: string
  mono?: boolean
  subtitleMono?: boolean
  /** False: the card can be pinned but never reports a selection (a code file that has no item behind it). */
  selectable?: boolean
  plane?: MapPlane
  /** What the renderer of the kind needs beyond this. */
  data?: unknown
}

export interface CanvasGroup {
  id: string
  title: string
  /** A folded group is one card; an open one is a frame around its members. */
  collapsed: boolean
  /** The id of the open frame this group stands in. */
  parent?: string
  kind?: string
  status?: CanvasStatus
  /** The count the group says about itself («6 действий»). */
  countLabel?: string
  /** A leftover group («Прочее»): a busy drawing orders it after the named ones. */
  minor?: boolean
  /** A frame (a service) rather than a group: the edges inside it are still drawn on a busy drawing. */
  frame?: boolean
  tooltip?: string
  mono?: boolean
  plane?: MapPlane
  data?: unknown
}

export interface CanvasEdge {
  id?: string
  from: string
  to: string
  label?: string
  /** Dashed: planned, or only a guess. */
  weak?: boolean
  tone?: CanvasTone
  /** How many underlying links the edge stands for (default 1). */
  count?: number
  /** The kinds of link it stands for; a busy drawing merges them and `describeEdge` says them. */
  relations?: readonly string[]
  /** Small text at the ends (cardinality). */
  fromMark?: string
  toMark?: string
}

export interface CanvasModel {
  nodes: readonly CanvasNode[]
  groups?: readonly CanvasGroup[]
  edges: readonly CanvasEdge[]
  /** The ids of everything drawn in the order it is laid out; default: the groups, then the nodes. */
  order?: readonly string[]
  /** Too big to draw every line: a grid, and the links of the card under the pointer only. */
  large?: boolean
}

export const edgeId = (e: Pick<CanvasEdge, "id" | "from" | "to">): string => e.id ?? `${e.from}>${e.to}`

export type CanvasEntry = { type: "node"; node: CanvasNode } | { type: "group"; group: CanvasGroup }

/** The nodes and groups of a model in the order they are laid out. Ids that name nothing are skipped; what `order` leaves out follows it. */
export function entriesOf(model: CanvasModel): CanvasEntry[] {
  const nodes = new Map(model.nodes.map((n) => [n.id, n]))
  const groups = new Map((model.groups ?? []).map((g) => [g.id, g]))
  const entry = (id: string): CanvasEntry | null => {
    const group = groups.get(id)
    if (group) return { type: "group", group }
    const node = nodes.get(id)
    return node ? { type: "node", node } : null
  }
  const ids = model.order ?? [...groups.keys(), ...nodes.keys()]
  const seen = new Set<string>()
  const out: CanvasEntry[] = []
  const take = (id: string) => {
    if (seen.has(id)) return
    seen.add(id)
    const e = entry(id)
    if (e) out.push(e)
  }
  for (const id of ids) take(id)
  for (const id of groups.keys()) take(id)
  for (const id of nodes.keys()) take(id)
  return out
}

/** The id of the container an entry stands in, if any. */
export const parentOf = (e: CanvasEntry): string | undefined => (e.type === "node" ? e.node.group : e.group.parent)
export const idOf = (e: CanvasEntry): string => (e.type === "node" ? e.node.id : e.group.id)
