/**
 * The server map on the canvas: the displayed graph of structure-map-model (`MapGraph`) as the canvas's neutral model.
 * Everything the owner reads on a card is made here (the kind line, the unnamed groups' names, the counts); the canvas
 * knows no request, table or service.
 */
import type { CanvasEdge, CanvasGroup, CanvasModel, CanvasNode } from "./canvas/model"
import type { DisplayEdge, DisplayNode, MapGraph } from "./structure-map-model"
import { planeOf } from "./structure-planes"

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** What a line says: its relation and how many links it stands for, or just how many when they are of several kinds. */
export function saidBy(e: { relations: readonly string[]; count: number }, t: Translate): string {
  return e.relations.length === 1
    ? `${t(`structure.relation.${e.relations[0]}`)}${e.count > 1 ? ` · ${e.count}` : ""}`
    : t("structure.summary.links", { count: Math.max(e.count, e.relations.length) })
}

/** The column a kind of card stands in on a busy map: who asks to the left, what is asked to the right. */
export const bandOfKind = (kind: string): number => (kind === "app" ? 0 : kind === "table" || kind === "service" || kind === "queue" ? 2 : 1)

function nodeOf(n: DisplayNode, t: Translate): CanvasNode | CanvasGroup {
  const plane = planeOf(n)
  if (n.type === "unit") {
    const u = n.unit!
    return { id: n.id, title: u.name, collapsed: !!n.collapsed, parent: n.parent, kind: "unit", frame: true, status: u.planned ? "planned" : undefined, countLabel: String(u.members.length), plane, data: { unitKey: u.key, count: u.members.length, recognised: u.recognised } }
  }
  if (n.type === "group") {
    const g = n.group!
    // The groups of tables, outside services and queues, and a large map's leftover endpoints have no name of their own
    const unnamed = g.label === ""
      ? g.kind === "table" ? t("structure.map.dataGroup") : g.kind === "service" ? t("structure.map.servicesGroup") : g.kind === "queue" ? t("structure.map.queuesGroup") : g.id.endsWith("~files") ? t("structure.logic.siteFiles") : g.id.endsWith("~pages") ? t("structure.map.pagesGroup") : g.id.endsWith("~misc") ? t("structure.resource.misc") : null
      : null
    // The number says what it counts, like a table says «12 полей» in the data view
    const countLabel = t(g.kind === "table" ? "structure.summary.tables" : g.kind === "module" ? "structure.summary.files" : g.kind === "service" ? "structure.summary.services" : g.kind === "queue" ? "structure.units.queues" : "structure.summary.actions", { count: g.members.length })
    return { id: n.id, title: unnamed ?? g.label, collapsed: !!n.collapsed, parent: n.parent, kind: g.kind, status: g.status, countLabel, mono: g.kind === "module", minor: g.label === "", plane }
  }
  const leaf = n.leaf!
  // Every card reads as its kind over its name; an endpoint with a title shows its address in the top line
  const endpoint = leaf.kind === "endpoint"
  const address = endpoint && !!leaf.tech
  return {
    id: n.id,
    title: leaf.title,
    subtitle: address ? leaf.tech! : t(`structure.look.kind.${leaf.kind}`),
    subtitleMono: address,
    kind: leaf.kind,
    status: leaf.known ? leaf.status : undefined,
    group: n.parent,
    tooltip: endpoint ? undefined : (leaf.tech ?? undefined),
    mono: leaf.kind === "module",
    selectable: leaf.known,
    plane,
  }
}

const edgeOf = (e: DisplayEdge): CanvasEdge => ({ id: e.id, from: e.from, to: e.to, weak: e.planned || e.likely, relations: e.relations, count: e.count })

export function mapToCanvas(graph: MapGraph, t: Translate): CanvasModel {
  const nodes: CanvasNode[] = []
  const groups: CanvasGroup[] = []
  for (const n of graph.nodes) {
    const made = nodeOf(n, t)
    if (n.type === "leaf") nodes.push(made as CanvasNode)
    else groups.push(made as CanvasGroup)
  }
  return { nodes, groups, edges: graph.edges.map(edgeOf), order: graph.nodes.map((n) => n.id), large: graph.large }
}
