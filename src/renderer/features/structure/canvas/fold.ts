/**
 * Folds a full model into what is on the drawing: a group that is not in `open` is one card, its members (and the groups
 * inside it) are left out, and every edge of a hidden member runs to the folded group that stands for it. Edges between
 * the same two displayed ends merge into one: their links are counted, the kinds of link joined, and the line is weak only
 * when every one of them is. This is the folding the screens map and the links layer use; the server map folds in its own
 * model (structure-map-model) because it also groups by resource and by service.
 */
import { edgeId, entriesOf, idOf, parentOf, type CanvasEdge, type CanvasGroup, type CanvasModel, type CanvasNode } from "./model"

export function foldCanvas(full: CanvasModel, open: ReadonlySet<string>): CanvasModel {
  const entries = entriesOf(full)
  const parents = new Map(entries.map((e) => [idOf(e), parentOf(e)]))
  const groupIds = new Set(entries.filter((e) => e.type === "group").map(idOf))
  // The displayed stand-in of an id: itself, or the outermost folded group it is inside
  const standIn = (id: string): string => {
    let shown = id
    for (let p = parents.get(id), depth = 0; p !== undefined && depth < 16; p = parents.get(p), depth += 1) {
      if (groupIds.has(p) && !open.has(p)) shown = p
    }
    return shown
  }
  const nodes: CanvasNode[] = []
  const groups: CanvasGroup[] = []
  const order: string[] = []
  for (const e of entries) {
    const id = idOf(e)
    if (standIn(id) !== id) continue
    order.push(id)
    if (e.type === "node") nodes.push(e.node)
    else groups.push({ ...e.group, collapsed: !open.has(id) })
  }
  const merged = new Map<string, { edge: CanvasEdge; labels: Set<string>; relations: Set<string>; weak: boolean; count: number }>()
  for (const e of full.edges) {
    const from = standIn(e.from)
    const to = standIn(e.to)
    if (from === to) continue
    const key = `${from}\u0000${to}`
    const seen = merged.get(key)
    if (seen) {
      seen.count += e.count ?? 1
      seen.weak = seen.weak && !!e.weak
      if (e.label) seen.labels.add(e.label)
      for (const r of e.relations ?? []) seen.relations.add(r)
      if (e.tone === "accent") seen.edge = { ...seen.edge, tone: "accent" }
    } else {
      merged.set(key, { edge: { ...e, id: `${from}>${to}`, from, to }, labels: new Set(e.label ? [e.label] : []), relations: new Set(e.relations ?? []), weak: !!e.weak, count: e.count ?? 1 })
    }
  }
  const edges: CanvasEdge[] = [...merged.values()].map(({ edge, labels, relations, weak, count }) => ({
    ...edge,
    id: edgeId(edge),
    label: labels.size === 1 ? [...labels][0] : undefined,
    relations: relations.size ? [...relations] : undefined,
    weak,
    count,
  }))
  return { nodes, groups, edges, order, large: full.large }
}
