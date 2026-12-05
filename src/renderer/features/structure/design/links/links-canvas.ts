/**
 * The «Связи» layer as the canvas's neutral model: three columns (Экраны | Запросы | Данные), the screens of a route section and
 * the requests of a resource in one frame, tables as cylinders. The drawing is always a grid in these bands, so a node never moves
 * when another is picked; the lines are the picked node's alone (screen → request → table, see `selectionOf`), none when nothing is
 * picked. Pure over the wire: the tab's view and the layout budget test share it.
 */
import { foldCanvas } from "../../canvas/fold"
import type { CanvasEdge, CanvasGroup, CanvasModel, CanvasNode, CanvasStatus } from "../../canvas/model"
import {
  holesOn, selectionOf, visibleNodes, type LinkColumns, type LinkEdge, type LinkRequest, type LinkScreen, type LinkTable, type LinksFilter, type LinksIndex,
} from "../../../../../shared/design-links"

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** At most this many cards and every frame is open; a bigger layer starts folded (the frames of what is picked or found open). */
export const SMALL_LAYER = 60
/** A search or filter that leaves at most this many cards opens every frame. */
export const FOUND_OPEN = 120

/** The column a kind of card stands in: who asks to the left, the data to the right. */
/**
 * The kind of a screen node of the links layer. It must not be `screen`: that kind belongs to the screens map, whose card needs the map's
 * node data, and the registry of kinds is shared by every layer, so a links node of kind `screen` would be drawn by that card and crash.
 */
export const SCREEN_LINK_KIND = "screen-link"
export const bandOfKind = (kind: string): number => (kind.startsWith("screen") ? 0 : kind.startsWith("request") ? 1 : 2)
export const RELATION_ORDER = ["calls", "reads", "writes"] as const

/** What a line says: its kind and how many bindings it stands for, or just how many when it is of several kinds. */
export function saidLink(e: { relations: readonly string[]; count: number }, t: Translate): string {
  return e.relations.length === 1 ? `${t(`structure.designLinks.relation.${e.relations[0]}`)}${e.count > 1 ? ` · ${e.count}` : ""}` : t("structure.designLinks.links", { count: Math.max(e.count, e.relations.length) })
}

export interface LinksCanvasInput {
  filter: LinksFilter
  selected: string | null
  /** The owner's choice per frame (true open, false folded); a frame not listed follows the default. */
  open: ReadonlyMap<string, boolean>
  t: Translate
}
export interface LinksCanvas {
  /** What is on the drawing: frames fold their members away. */
  model: CanvasModel
  /** The displayed ids the canvas lights (the picked node and the far ends it reaches); null when nothing is picked. */
  focus: string[] | null
  /** The displayed card that is picked; null when it is hidden (folded away, filtered out) or nothing is picked. */
  selectedId: string | null
  /** Every card the filter leaves, in the order of its column: what the arrow keys walk, folded away or not. */
  columns: LinkColumns
  /** The frame each card stands in. */
  groupOf: ReadonlyMap<string, string>
  openIds: ReadonlySet<string>
  /** Cards left by the filter, per column. */
  shown: { screens: number; requests: number; tables: number }
  /** Frames and cards on the drawing. */
  drawn: number
}

interface FrameDraft { id: string; title: string; kind: "screen-group" | "request-group"; members: string[]; mono: boolean; minor: boolean; attention: boolean }

/** Cards of one column in sorted order, a frame around every set of two or more that share a key. */
function frames<T extends { key: string }>(
  list: readonly T[], keyOf: (item: T) => string, make: (shared: string, members: T[]) => Omit<FrameDraft, "members" | "attention" | "id"> & { id: string }, attention: (item: T) => boolean,
): { order: string[]; frames: FrameDraft[]; groupOf: Map<string, string> } {
  const by = new Map<string, T[]>()
  for (const item of list) {
    const k = keyOf(item)
    const l = by.get(k)
    if (l) l.push(item)
    else by.set(k, [item])
  }
  const out: FrameDraft[] = []
  const groupOf = new Map<string, string>()
  const order: string[] = []
  const placed = new Set<string>()
  for (const item of list) {
    const k = keyOf(item)
    const members = by.get(k)!
    if (members.length < 2) { order.push(item.key); continue }
    if (placed.has(k)) continue
    placed.add(k)
    const made = make(k, members)
    out.push({ ...made, members: members.map((m) => m.key), attention: members.some(attention) })
    for (const m of members) groupOf.set(m.key, made.id)
    order.push(made.id)
  }
  return { order, frames: out, groupOf }
}

export function linksCanvas(index: LinksIndex, input: LinksCanvasInput): LinksCanvas {
  const { t } = input
  const { wire } = index
  const visible = visibleNodes(index, input.filter)
  const shownKey = (k: string) => visible === null || visible.has(k)
  const screens = wire.screens.filter((s) => shownKey(s.key))
  const requests = wire.requests.filter((r) => shownKey(r.key))
  const tables = wire.tables.filter((x) => shownKey(x.key))
  const leaves = screens.length + requests.length + tables.length

  const apps = new Set(wire.screens.map((s) => s.app))
  const units = new Set(wire.requests.map((r) => r.unit ?? ""))
  const sFrames = frames(
    screens, (s) => `${s.app}\u0000${s.section}`,
    (k, members) => {
      const first = members[0]!
      const path = first.section ? `/${first.section}` : "/"
      return { id: `group:screens:${k}`, title: apps.size > 1 ? `${first.app} ${path}` : path, kind: "screen-group", mono: true, minor: false }
    },
    (s) => holesOn(index, s.key).length > 0,
  )
  const rFrames = frames(
    requests, (r) => `${r.unit ?? ""}\u0000${r.group}`,
    (k, members) => {
      const first = members[0]!
      const name = first.group || t("structure.designLinks.groupOther")
      return { id: `group:requests:${k}`, title: units.size > 1 && first.unit ? `${first.unit} · ${name}` : name, kind: "request-group", mono: false, minor: first.group === "" }
    },
    (r) => holesOn(index, r.key).length > 0,
  )
  const frameList = [...sFrames.frames, ...rFrames.frames]
  const groupOf = new Map([...sFrames.groupOf, ...rFrames.groupOf])

  // which frames are open: the owner's choice, else all of a small layer (or a small result), else the ones holding the picked card
  const picked = input.selected
  const defaultOpen = leaves <= SMALL_LAYER || (visible !== null && leaves <= FOUND_OPEN)
  const openIds = new Set<string>()
  for (const f of frameList) if (input.open.get(f.id) ?? (defaultOpen || (picked !== null && f.members.includes(picked)))) openIds.add(f.id)

  const statusOf = (key: string, planned: boolean, unknown = false): CanvasStatus => (unknown || holesOn(index, key).length > 0 ? "attention" : planned ? "planned" : "ok")
  const nodes: CanvasNode[] = []
  const countText = (kind: "requests" | "screens", n: number) => (n > 0 ? t(`structure.designLinks.count.${kind}`, { count: n }) : undefined)
  for (const s of screens) nodes.push(screenNode(s, groupOf.get(s.key), statusOf(s.key, false), countText("requests", s.requests.length)))
  for (const r of requests) {
    const unknown = wire.serverRead && !r.known
    nodes.push(requestNode(r, groupOf.get(r.key), statusOf(r.key, r.inPlan && !r.inCode, unknown), t, wire.serverRead, countText("screens", r.screens.length)))
  }
  for (const x of tables) nodes.push(tableNode(x, statusOf(x.key, x.inPlan && !x.inCode), t, countText("requests", x.requests.length)))

  const groups: CanvasGroup[] = frameList.map((f) => ({
    id: f.id, title: f.title, collapsed: !openIds.has(f.id), kind: f.kind, mono: f.mono, minor: f.minor, status: f.attention ? "attention" : undefined,
    countLabel: t(`structure.designLinks.count.${f.kind === "screen-group" ? "screens" : "requests"}`, { count: f.members.length }),
  }))

  // the lines: the picked card's alone
  const sel = picked !== null && shownKey(picked) ? selectionOf(index, picked) : null
  const edges: CanvasEdge[] = []
  if (sel) {
    for (const e of sel.edges) {
      if (!shownKey(e.from) || !shownKey(e.to)) continue
      edges.push(edgeOf(e, index, t))
    }
  }

  const full: CanvasModel = {
    nodes, groups, edges, large: true,
    order: [...sFrames.order, ...rFrames.order, ...tables.map((x) => x.key)],
  }
  const model = foldCanvas(full, openIds)
  const displayed = new Set<string>([...model.nodes.map((n) => n.id), ...(model.groups ?? []).map((g) => g.id)])
  const standIn = (key: string): string => { const g = groupOf.get(key); return g && !openIds.has(g) ? g : key }
  const focus = sel ? [...new Set(sel.focus.filter(shownKey).map(standIn))].filter((id) => displayed.has(id)) : []
  return {
    model,
    focus: sel && focus.length ? focus : null,
    selectedId: sel && displayed.has(sel.key) ? sel.key : null,
    columns: { screens: screens.map((s) => s.key), requests: requests.map((r) => r.key), tables: tables.map((x) => x.key) },
    groupOf, openIds,
    shown: { screens: screens.length, requests: requests.length, tables: tables.length },
    drawn: model.nodes.length + (model.groups?.length ?? 0),
  }
}

function edgeOf(e: LinkEdge, index: LinksIndex, t: Translate): CanvasEdge {
  const request = index.requests.get(e.to)
  // a screen's binding to a request nobody has proposed is as unsure as a planned one
  const weak = e.planned || (e.relation !== "writes" && e.from.startsWith("screen:") && !!request && !request.known && index.wire.serverRead)
  return { id: e.id, from: e.from, to: e.to, label: t(`structure.designLinks.relation.${e.relation}`), relations: [e.relation], weak, count: Math.max(1, e.via.length) }
}

const withCount = (line: string, count: string | undefined): string => (count ? `${line} · ${count}` : line)

function screenNode(s: LinkScreen, group: string | undefined, status: CanvasStatus, count: string | undefined): CanvasNode {
  return { id: s.key, title: s.name, subtitle: withCount(s.route, count), subtitleMono: true, kind: SCREEN_LINK_KIND, status, group, tooltip: s.key }
}

function requestNode(r: LinkRequest, group: string | undefined, status: CanvasStatus, t: Translate, serverRead: boolean, count: string | undefined): CanvasNode {
  const line = !r.known && serverRead ? "notFound" : r.inPlan && !r.inCode ? (r.planState === "approved" ? "approved" : "proposed") : "request"
  return { id: r.key, title: r.label, subtitle: withCount(t(`structure.designLinks.requestLine.${line}`), count), kind: "request", status, group, tooltip: r.label }
}

function tableNode(x: LinkTable, status: CanvasStatus, t: Translate, count: string | undefined): CanvasNode {
  return { id: x.key, title: x.name, subtitle: withCount(t("structure.designLinks.kind.table"), count), kind: "table", status, tooltip: x.key, mono: true }
}
