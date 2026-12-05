/**
 * Links and backend of the canvas.
 *
 * Two layers sit on a node and survive a re-import: the prototype (`interactions`, the Figma shape kept verbatim: trigger and actions)
 * and the backend binding (`gora.bind`). This file is the one place that reads, edits, checks and projects them:
 *
 *   readLinks / setLink / removeLink / applyLinkOp   the prototype as «this element, on this trigger, goes there»
 *   overviewArrows                                    the geometry of the arrows on the overview (the editor draws them)
 *   readBinds / setBind / applyBindOp / suggestBinds  the binding of a node to the server, and proposals that change nothing
 *   checkLinks                                        findings (dangling transition, unknown request, a read without states ...)
 *   projectScreen / journeysOfFlows                   what the screen files of «Схема» and the journeys get from the canvas, so
 *                                                     deriveLinks, impact and closing keep working without knowing the canvas
 *
 * Pure: no DOM, no node, no electron. The tool of the agent (`canvas` link/bind) and the editor call the same functions.
 */
import { canonicalEndpointRef, DESIGN_LIMITS, isSlug, type DesignJourney, type DesignScreen, type ScreenAction } from "../design"
import { setFields } from "./edit"
import { BindSchema, type Bind, type Board, type CanvasDocument, type CanvasNode, type Interaction } from "./model"
import { projectInteractions } from "./prototype"
import { translit } from "./translit"

// ---- the vocabulary ----
export const LINK_TRIGGERS = ["click", "press", "hover", "drag", "enter", "leave", "down", "up", "after", "key"] as const
export type LinkTrigger = (typeof LINK_TRIGGERS)[number]
export const LINK_DOS = ["go", "replace", "overlay", "scroll", "back", "close", "url", "set", "cond"] as const
export type LinkDo = (typeof LINK_DOS)[number]

const TRIGGER_FIGMA: Record<LinkTrigger, string> = { click: "ON_CLICK", press: "ON_PRESS", hover: "ON_HOVER", drag: "ON_DRAG", enter: "MOUSE_ENTER", leave: "MOUSE_LEAVE", down: "MOUSE_DOWN", up: "MOUSE_UP", after: "AFTER_TIMEOUT", key: "ON_KEY_DOWN" }
const FIGMA_TRIGGER = Object.fromEntries(Object.entries(TRIGGER_FIGMA).map(([k, v]) => [v, k])) as Record<string, LinkTrigger>
const NAV_FIGMA: Partial<Record<LinkDo, string>> = { go: "NAVIGATE", replace: "SWAP", overlay: "OVERLAY", scroll: "SCROLL_TO" }
const FIGMA_NAV: Record<string, LinkDo> = { NAVIGATE: "go", SWAP: "replace", CHANGE_TO: "replace", OVERLAY: "overlay", SCROLL_TO: "scroll" }
/** The do's that name a place: a board (go, replace, overlay) or a node of a board (scroll). */
export const TARGET_DOS: readonly LinkDo[] = ["go", "replace", "overlay", "scroll"]
const BOARD_DOS: readonly LinkDo[] = ["go", "replace", "overlay"]
const MOTIONS = ["DISSOLVE", "SMART_ANIMATE", "MOVE_IN", "MOVE_OUT", "PUSH", "SLIDE_IN", "SLIDE_OUT"] as const

/** What an editor or an agent says about a link; `to` is a board id, a node id, a screen key `screen:web/cart` or a board name. */
export interface LinkSpec {
  on: LinkTrigger
  do: LinkDo
  to?: string
  url?: string
  /** after: the delay in ms. */
  ms?: number
  /** key: the key code. */
  key?: string
  /** A Figma transition type (DISSOLVE, SMART_ANIMATE, MOVE_IN ...) and its duration in ms. */
  tr?: string
  trMs?: number
  /** Route arguments (`{ id: "$row.id" }`): the value the destination reads. */
  args?: Record<string, string>
}

/** One reaction of a node as the editor reads it. `id` is `<node>#<interaction>` (`#<i>.<action>` for the second action of one interaction). */
export interface LinkRef {
  id: string
  node: string
  nodeName: string
  board: string
  index: number
  on: LinkTrigger
  do: LinkDo
  /** The destination as stored (a node id); null when there is none. */
  to: string | null
  /** The board of the destination; null when it does not exist. */
  toBoard: string | null
  url?: string
  ms?: number
  key?: string
  tr?: string
  trMs?: number
  args?: Record<string, string>
  /** A transition to a board or a node that is not in the document. */
  dangling: boolean
}

const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {})

function specOfInteraction(i: Interaction, a: Record<string, unknown>): Omit<LinkSpec, "to"> & { to: string | null } | null {
  const trig = asObj(i.trigger)
  const on = FIGMA_TRIGGER[String(trig.type ?? "")]
  if (!on) return null
  const type = String(a.type ?? "")
  let d: LinkDo | null = null
  if (type === "NODE") d = FIGMA_NAV[String(a.navigation ?? "NAVIGATE")] ?? null
  else if (type === "BACK") d = "back"
  else if (type === "CLOSE") d = "close"
  else if (type === "URL") d = "url"
  else if (type === "SET_VARIABLE" || type === "SET_VARIABLE_MODE") d = "set"
  else if (type === "CONDITIONAL") d = "cond"
  if (!d) return null
  const tr = asObj(a.transition)
  const keyCodes = Array.isArray(trig.keyCodes) ? trig.keyCodes : []
  const args = asObj(a.args)
  return {
    on, do: d,
    to: typeof a.destinationId === "string" ? a.destinationId : null,
    ...(d === "url" ? { url: String(a.url ?? "") } : {}),
    ...(on === "after" && typeof trig.timeout === "number" ? { ms: Math.round(trig.timeout * 1000) } : {}),
    ...(on === "key" && keyCodes.length ? { key: String(keyCodes[0]) } : {}),
    ...(typeof tr.type === "string" ? { tr: tr.type, ...(typeof tr.duration === "number" ? { trMs: tr.duration } : {}) } : {}),
    ...(Object.keys(args).length ? { args: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, String(v)])) } : {}),
  }
}

/** The Figma interaction a spec stands for. `to` must already be a node id (use `resolveTarget`). */
export function interactionOf(spec: LinkSpec, keep?: Interaction, actionIndex = 0): Interaction {
  const trigger: Record<string, unknown> = { ...asObj(keep?.trigger), type: TRIGGER_FIGMA[spec.on] }
  if (spec.on === "after") trigger.timeout = (spec.ms ?? 1000) / 1000
  else delete trigger.timeout
  if (spec.on === "key") trigger.keyCodes = [spec.key ?? "Enter"]
  else delete trigger.keyCodes
  let action: Record<string, unknown>
  if (spec.do === "back") action = { type: "BACK" }
  else if (spec.do === "close") action = { type: "CLOSE" }
  else if (spec.do === "url") action = { type: "URL", url: spec.url ?? "", openInNewTab: true }
  else {
    action = { type: "NODE", destinationId: spec.to ?? null, navigation: NAV_FIGMA[spec.do] ?? "NAVIGATE" }
    if (spec.tr) action.transition = { type: spec.tr, ...(spec.trMs ? { duration: spec.trMs } : {}) }
    else action.transition = null
  }
  if (spec.args && Object.keys(spec.args).length) action.args = spec.args
  // only the action at `actionIndex` is rewritten: the other actions of the same Figma interaction stay as they were
  const actions = [...(keep?.actions ?? [])] as unknown[]
  if (actionIndex >= 0 && actionIndex < actions.length) actions[actionIndex] = action
  else actions.push(action)
  return { ...(keep ?? {}), trigger: trigger as Interaction["trigger"], actions: actions as never } as Interaction
}

/** The place of every node: its board, and the node by id (one pass). */
function indexOf(doc: Pick<CanvasDocument, "boards">) {
  const boardOf = new Map<string, string>()
  const byId = new Map<string, CanvasNode>()
  const boards = new Map<string, Board>()
  for (const b of doc.boards) { boards.set(b.header.id, b); for (const n of b.nodes) { boardOf.set(n.id, b.header.id); byId.set(n.id, n) } }
  return { boardOf, byId, boards }
}

// ---- reading ----
export function readLinks(doc: Pick<CanvasDocument, "boards">): LinkRef[] {
  const { boardOf } = indexOf(doc)
  const out: LinkRef[] = []
  for (const b of doc.boards) for (const n of b.nodes) {
    ;(n.interactions ?? []).forEach((i, index) => {
      ;(i.actions ?? []).forEach((a, j) => {
        const s = specOfInteraction(i, asObj(a))
        if (!s) return
        const toBoard = s.to ? boardOf.get(s.to) ?? null : null
        const needsTarget = TARGET_DOS.includes(s.do)
        out.push({ id: `${n.id}#${index}${j ? `.${j}` : ""}`, node: n.id, nodeName: n.name, board: b.header.id, index, on: s.on, do: s.do, to: s.to, toBoard, ...(s.url !== undefined ? { url: s.url } : {}), ...(s.ms !== undefined ? { ms: s.ms } : {}), ...(s.key !== undefined ? { key: s.key } : {}), ...(s.tr !== undefined ? { tr: s.tr } : {}), ...(s.trMs !== undefined ? { trMs: s.trMs } : {}), ...(s.args ? { args: s.args } : {}), dangling: needsTarget && toBoard === null })
      })
    })
  }
  return out
}

export const linksOfNode = (doc: Pick<CanvasDocument, "boards">, nodeId: string): LinkRef[] => readLinks(doc).filter((l) => l.node === nodeId)

/** A board id, a node id, a screen key or a board name (in this order) to the node id the interaction stores (a board's root node id is the board id). */
export function resolveTarget(doc: Pick<CanvasDocument, "boards">, ref: string): { board: string; node: string } | null {
  const r = ref.trim()
  if (!r) return null
  const { boardOf, boards } = indexOf(doc)
  const hit = boardOf.get(r)
  if (hit) return { board: hit, node: r }
  const bySreen = doc.boards.find((b) => b.header.screen === r)
  if (bySreen) return { board: bySreen.header.id, node: bySreen.header.id }
  const low = r.toLowerCase()
  const byName = doc.boards.filter((b) => b.header.name.toLowerCase() === low)
  // a name shared by two sizes of one screen is ambiguous: the first (the phone) is taken, the caller can say the id
  const first = byName[0]
  if (first && boards.has(first.header.id)) return { board: first.header.id, node: first.header.id }
  return null
}

/** `keepUrl`: the address the link has now, so a trigger edit of an imported mailto:/tel: link is not refused. */
export function validateSpec(doc: Pick<CanvasDocument, "boards">, spec: LinkSpec, keepUrl?: string): string | null {
  if (!LINK_TRIGGERS.includes(spec.on)) return `on must be one of ${LINK_TRIGGERS.join(", ")}`
  if (!LINK_DOS.includes(spec.do)) return `do must be one of ${LINK_DOS.join(", ")}`
  if (spec.tr && !(MOTIONS as readonly string[]).includes(spec.tr)) return `tr must be one of ${MOTIONS.join(", ")}`
  if (BOARD_DOS.includes(spec.do)) {
    const t = spec.to ? resolveTarget(doc, spec.to) : null
    if (!t) return `${spec.do} needs "to": a board id, a screen key or a board name that exists`
  } else if (spec.do === "scroll") {
    if (!spec.to || !indexOf(doc).byId.has(spec.to)) return `scroll needs "to": the id of a node that exists`
  } else if (spec.do === "url" && spec.url !== keepUrl) {
    if (!/^https?:\/\/\S{1,2000}$/.test(spec.url ?? "")) return `url needs an http(s) address`
  }
  return null
}

// ---- editing ----
/** The interactions of a node with `spec` set at `index` (appended when `index` is not a place), or null when nothing can be written. */
function withSpec(node: CanvasNode, spec: LinkSpec, index?: number, actionIndex = 0): Interaction[] {
  const list = [...(node.interactions ?? [])]
  if (index !== undefined && index >= 0 && index < list.length) list[index] = interactionOf(spec, list[index], actionIndex)
  else list.push(interactionOf(spec))
  return list
}

/** Writes a link on a node. `spec.to` is resolved to a node id here; an invalid spec returns the board as it was. */
export function setLink(doc: Pick<CanvasDocument, "boards">, boardId: string, nodeId: string, spec: LinkSpec, index?: number, actionIndex = 0, keepUrl?: string): Board {
  const board = doc.boards.find((b) => b.header.id === boardId)!
  const node = board.nodes.find((n) => n.id === nodeId)
  if (!node || validateSpec(doc, spec, keepUrl)) return board
  const to = BOARD_DOS.includes(spec.do) ? resolveTarget(doc, spec.to ?? "")!.node : spec.to
  return setFields(board, nodeId, { interactions: withSpec(node, { ...spec, to }, index, actionIndex) })
}

export function removeLink(board: Board, nodeId: string, index: number, actionIndex?: number): Board {
  const node = board.nodes.find((n) => n.id === nodeId)
  if (!node?.interactions || index < 0 || index >= node.interactions.length) return board
  const hit = node.interactions[index]!
  const acts = hit.actions ?? []
  // one action of several: only that action goes, the interaction stays with the rest
  const next = actionIndex !== undefined && acts.length > 1 && actionIndex >= 0 && actionIndex < acts.length
    ? node.interactions.map((i, k) => (k === index ? ({ ...i, actions: acts.filter((_, j) => j !== actionIndex) } as Interaction) : i))
    : node.interactions.filter((_, i) => i !== index)
  return setFields(board, nodeId, { interactions: next })
}

/** Which of the links a node has points at `link` (the id from `readLinks`) as `{ node, index }`. */
export function parseLinkId(id: string): { node: string; index: number; action: number } | null {
  const m = /^(.+)#(\d+)(?:\.(\d+))?$/.exec(id)
  return m ? { node: m[1]!, index: Number(m[2]), action: m[3] ? Number(m[3]) : 0 } : null
}

export type LinkOp =
  | { op: "add"; node: string; spec: LinkSpec }
  | { op: "set"; link: string; spec: Partial<LinkSpec> }
  | { op: "remove"; link: string }
  | { op: "clear"; node: string }
export type OpResult = { ok: true; doc: CanvasDocument; changed: string[]; link?: LinkRef } | { ok: false; error: string }

const replaceBoard = (doc: CanvasDocument, next: Board): CanvasDocument => ({ ...doc, boards: doc.boards.map((b) => (b.header.id === next.header.id ? next : b)) })

/** The `link` action of the canvas tool and the editor's panel: one function, same checks. Returns the new document and the boards that changed. */
export function applyLinkOp(doc: CanvasDocument, op: LinkOp): OpResult {
  const { boardOf } = indexOf(doc)
  if (op.op === "add" || op.op === "clear") {
    const boardId = boardOf.get(op.node)
    if (!boardId) return { ok: false, error: `No node ${op.node}` }
    const board = doc.boards.find((b) => b.header.id === boardId)!
    if (op.op === "clear") {
      const next = setFields(board, op.node, { interactions: [] })
      return { ok: true, doc: replaceBoard(doc, next), changed: next === board ? [] : [boardId] }
    }
    const err = validateSpec(doc, op.spec)
    if (err) return { ok: false, error: err }
    const next = setLink(doc, boardId, op.node, op.spec)
    const nextDoc = replaceBoard(doc, next)
    const count = next.nodes.find((n) => n.id === op.node)?.interactions?.length ?? 1
    return { ok: true, doc: nextDoc, changed: [boardId], link: readLinks(nextDoc).find((l) => l.node === op.node && l.index === count - 1 && l.id.indexOf(".") < 0) }
  }
  const at = parseLinkId(op.link)
  if (!at) return { ok: false, error: `"${op.link}" is not a link id (node#index)` }
  const boardId = boardOf.get(at.node)
  if (!boardId) return { ok: false, error: `No node ${at.node}` }
  const board = doc.boards.find((b) => b.header.id === boardId)!
  const current = readLinks(doc).find((l) => l.id === `${at.node}#${at.index}${at.action ? `.${at.action}` : ""}`)
  if (!current) return { ok: false, error: `${at.node} has no link ${at.index}` }
  if (op.op === "remove") {
    const next = removeLink(board, at.node, at.index, at.action)
    return { ok: true, doc: replaceBoard(doc, next), changed: [boardId] }
  }
  if (current.do === "set" || current.do === "cond") return { ok: false, error: `${op.link} is a Figma ${current.do === "set" ? "variable" : "conditional"} action: it is kept as it is and cannot be edited here` }
  const merged: LinkSpec = { on: current.on, do: current.do, ...(current.to ? { to: current.to } : {}), ...(current.url !== undefined ? { url: current.url } : {}), ...(current.ms !== undefined ? { ms: current.ms } : {}), ...(current.key !== undefined ? { key: current.key } : {}), ...(current.tr !== undefined ? { tr: current.tr } : {}), ...(current.trMs !== undefined ? { trMs: current.trMs } : {}), ...(current.args ? { args: current.args } : {}), ...op.spec }
  const err = validateSpec(doc, merged, current.url)
  if (err) return { ok: false, error: err }
  const next = setLink(doc, boardId, at.node, merged, at.index, at.action, current.url)
  const nextDoc = replaceBoard(doc, next)
  return { ok: true, doc: nextDoc, changed: next === board ? [] : [boardId], link: readLinks(nextDoc).find((l) => l.id === current.id) }
}

// ---- the overview: arrows ----
export interface LinkBox { x: number; y: number; w: number; h: number }
export interface Arrow {
  id: string
  link: LinkRef
  /** The element the arrow starts from, in world units. */
  el: LinkBox
  /** Start (on the element), end (on the target board) and the two control points, in world units. */
  a: { x: number; y: number }
  b: { x: number; y: number }
  c1: { x: number; y: number }
  c2: { x: number; y: number }
  /** The label sits here. */
  mid: { x: number; y: number }
  path: string
}
export interface ArrowGeometry {
  /** A board's box in world units. */
  board: (id: string) => LinkBox | null
  /** A node's box in world units (measured, so auto-layout is right); null falls back to the board. */
  node: (boardId: string, nodeId: string) => LinkBox | null
  /** Every board's box: with it an arrow that would run through a board in between goes over the row instead. */
  all?: () => readonly LinkBox[]
  /** World units per screen pixel (1 / zoom): margins and the gap between lanes stay the same on the screen. */
  unit?: number
}

const r1 = (n: number): number => Math.round(n * 10) / 10

/**
 * The arrow of one link: from the edge of the element that faces the target to the edge of the target board that faces the element
 * (side by side: left/right, otherwise top/bottom), as a cubic curve. Links with no target board (back, close, url, a dangling one)
 * and links inside one board (scroll) have no arrow.
 */
export function arrowOf(link: LinkRef, geo: ArrowGeometry): Arrow | null {
  if (!link.toBoard || link.toBoard === link.board || !BOARD_DOS.includes(link.do)) return null
  const fb = geo.board(link.board)
  const tb = geo.board(link.toBoard)
  if (!fb || !tb) return null
  const el = geo.node(link.board, link.node) ?? fb
  let a: { x: number; y: number }, b: { x: number; y: number }, c1: { x: number; y: number }, c2: { x: number; y: number }
  const toRight = tb.x >= fb.x + fb.w - 1
  const toLeft = tb.x + tb.w <= fb.x + 1
  if (toRight || toLeft) {
    a = { x: toRight ? el.x + el.w : el.x, y: el.y + el.h / 2 }
    b = { x: toRight ? tb.x : tb.x + tb.w, y: Math.min(tb.y + tb.h - 24, Math.max(tb.y + 24, tb.y + (a.y - fb.y))) }
    const d = Math.max(60, Math.abs(b.x - a.x) / 2)
    c1 = { x: a.x + (toRight ? d : -d), y: a.y }
    c2 = { x: b.x + (toRight ? -d : d), y: b.y }
  } else {
    const below = tb.y >= fb.y
    a = { x: el.x + el.w / 2, y: below ? el.y + el.h : el.y }
    b = { x: tb.x + tb.w / 2, y: below ? tb.y : tb.y + tb.h }
    const d = Math.max(60, Math.abs(b.y - a.y) / 2)
    c1 = { x: a.x, y: a.y + (below ? d : -d) }
    c2 = { x: b.x, y: b.y + (below ? -d : d) }
  }
  const mid = { x: (a.x + 3 * c1.x + 3 * c2.x + b.x) / 8, y: (a.y + 3 * c1.y + 3 * c2.y + b.y) / 8 }
  const f = (p: { x: number; y: number }) => `${r1(p.x)} ${r1(p.y)}`
  return { id: link.id, link, el, a, b, c1, c2, mid, path: `M ${f(a)} C ${f(c1)}, ${f(c2)}, ${f(b)}` }
}

const same = (a: LinkBox, b: LinkBox): boolean => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h
const crosses = (box: LinkBox, x1: number, x2: number, y1: number, y2: number): boolean => box.x < Math.max(x1, x2) && box.x + box.w > Math.min(x1, x2) && box.y < Math.max(y1, y2) + 4 && box.y + box.h > Math.min(y1, y2) - 4

/** The arrow over the row of boards: up from the element, along a lane above every board, down onto the top edge of the target, with rounded corners. */
function overRow(arrow: Arrow, top: number, tb: LinkBox, lane: number, slot: number, unit: number): Arrow {
  const laneY = top - (46 + lane * 26) * unit
  const a = { x: arrow.el.x + arrow.el.w / 2, y: arrow.el.y }
  const shift = (slot % 2 ? 1 : -1) * Math.ceil(slot / 2) * 16 * unit
  const b = { x: Math.min(tb.x + tb.w - 12 * unit, Math.max(tb.x + 12 * unit, tb.x + tb.w * 0.7 + shift)), y: tb.y }
  const dir = Math.sign(b.x - a.x) || 1
  const r = Math.min(10 * unit, Math.abs(b.x - a.x) / 2)
  const f = (x: number, y: number) => `${r1(x)} ${r1(y)}`
  const path = `M ${f(a.x, a.y)} L ${f(a.x, laneY + r)} Q ${f(a.x, laneY)}, ${f(a.x + dir * r, laneY)} L ${f(b.x - dir * r, laneY)} Q ${f(b.x, laneY)}, ${f(b.x, laneY + r)} L ${f(b.x, b.y)}`
  return { ...arrow, a, b, c1: { x: a.x, y: laneY }, c2: { x: b.x, y: b.y - 20 * unit }, mid: { x: (a.x + b.x) / 2, y: laneY }, path }
}

/**
 * The arrows of all links. Where a straight run would cut through a board that stands between the two (screens in one row), the arrow
 * goes over the row instead, each one on its own lane when their spans overlap, and onto its own spot of the target's top edge, so
 * parallel arrows stay apart and their labels do not sit on each other.
 */
export function overviewArrows(links: readonly LinkRef[], geo: ArrowGeometry): Arrow[] {
  const boards = geo.all?.() ?? []
  const unit = geo.unit ?? 1
  const top = boards.length ? Math.min(...boards.map((b) => b.y)) : 0
  const lanes: Array<Array<[number, number]>> = []
  const slots = new Map<string, number>()
  const out: Arrow[] = []
  for (const l of links) {
    const arrow = arrowOf(l, geo)
    if (!arrow) continue
    const fb = geo.board(l.board)
    const tb = geo.board(l.toBoard!)
    const horizontal = !!fb && !!tb && (tb.x >= fb.x + fb.w - 1 || tb.x + tb.w <= fb.x + 1)
    const lo = Math.min(arrow.a.x, arrow.b.x), hi = Math.max(arrow.a.x, arrow.b.x)
    const blocked = horizontal && boards.some((b) => !same(b, fb!) && !same(b, tb!) && crosses(b, arrow.a.x, arrow.b.x, arrow.a.y, arrow.b.y))
    if (!blocked || !tb) { out.push(arrow); continue }
    let lane = lanes.findIndex((spans) => spans.every(([s, e]) => hi < s || lo > e))
    if (lane < 0) { lane = lanes.length; lanes.push([]) }
    lanes[lane]!.push([lo - 90 * unit, hi + 90 * unit])
    const key = l.toBoard!
    const slot = slots.get(key) ?? 0
    slots.set(key, slot + 1)
    out.push(overRow(arrow, top, tb, lane, slot, unit))
  }
  return out
}

// ---- journeys ----
const slugOf = (s: string): string => translit(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "flow"

/** The first TEXT inside a node (or the node's own name): what a button says. */
export function labelOfNode(board: Board, nodeId: string): string {
  const node = board.nodes.find((n) => n.id === nodeId)
  if (!node) return ""
  if (node.type === "TEXT" && node.characters) return node.characters.trim().replace(/\s+/g, " ").slice(0, 80)
  const stack = [nodeId]
  const kids = new Map<string, CanvasNode[]>()
  for (const n of board.nodes) if (n.p) { const l = kids.get(n.p); if (l) l.push(n); else kids.set(n.p, [n]) }
  while (stack.length) {
    const id = stack.shift()!
    for (const c of kids.get(id) ?? []) { if (c.type === "TEXT" && c.characters?.trim()) return c.characters.trim().replace(/\s+/g, " ").slice(0, 80); stack.push(c.id) }
  }
  return node.name.slice(0, 80)
}

/**
 * The flows of the pages (`flowStartingPoints`) as drafts of journeys: from the start board along the transitions that name a screen,
 * breadth first, each screen once. A board with no screen is left out and listed in `unlinked` (the owner links it first). `successEnd`
 * is the last screen reached (the owner picks another with one click).
 */
export function journeysOfFlows(doc: Pick<CanvasDocument, "boards" | "index">): Array<{ journey: DesignJourney; unlinked: string[] }> {
  const links = readLinks(doc).filter((l) => l.toBoard && BOARD_DOS.includes(l.do))
  const screenOf = new Map(doc.boards.map((b) => [b.header.id, b.header.screen] as const))
  const { boardOf } = indexOf(doc)
  const out: Array<{ journey: DesignJourney; unlinked: string[] }> = []
  const used = new Set<string>()
  for (const page of doc.index.pages) for (const start of page.flowStartingPoints ?? []) {
    const root = boardOf.get(start.nodeId)
    if (!root) continue
    const seen = new Set([root])
    const order = [root]
    for (let i = 0; i < order.length; i++) for (const l of links) if (l.board === order[i] && l.toBoard && !seen.has(l.toBoard)) { seen.add(l.toBoard); order.push(l.toBoard) }
    const steps = order.map((id) => screenOf.get(id)).filter((s): s is string => !!s)
    const unlinked = order.filter((id) => !screenOf.get(id))
    if (steps.length === 0) continue
    let slug = slugOf(start.name || page.name)
    for (let n = 2; used.has(slug); n++) slug = `${slugOf(start.name || page.name).slice(0, 36)}-${n}`
    used.add(slug)
    out.push({
      journey: {
        key: `journey:${slug}`, name: (start.name || page.name).slice(0, 80),
        purpose: "Сценарий из прототипа Figma: проверьте, где он успешно заканчивается.", // i18n-ignore: a draft text written into the design file
        steps: steps.slice(0, DESIGN_LIMITS.steps).map((ref) => ({ ref })), successEnd: steps[Math.min(steps.length, DESIGN_LIMITS.steps) - 1]!,
      } as DesignJourney,
      unlinked,
    })
  }
  return out
}

// ---- binding ----
export interface BindRef { board: string; node: string; nodeName: string; bind: Bind }

/** A node's binding as an object: an old string value is a request key (a call), anything else that does not parse is ignored. */
export function bindOf(node: Pick<CanvasNode, "gora">): Bind | null {
  const v = node.gora?.bind
  if (!v) return null
  if (typeof v === "string") { const e = canonicalEndpointRef(v.startsWith("endpoint:") ? v : `endpoint:${v}`); return e ? { kind: "call", endpoint: e, on: "click" } : null }
  const r = BindSchema.safeParse(v)
  return r.success ? (r.data as Bind) : null
}

export function readBinds(doc: Pick<CanvasDocument, "boards">): BindRef[] {
  const out: BindRef[] = []
  for (const b of doc.boards) for (const n of b.nodes) { const bind = bindOf(n); if (bind) out.push({ board: b.header.id, node: n.id, nodeName: n.name, bind }) }
  return out
}

/** `data` id of a read: a slug of the resource (`/api/orders/:id` -> `orders`). */
export function dataIdOf(endpoint: string | undefined, fallback: string): string {
  const path = endpoint ? /\s(\/\S*)$/.exec(endpoint)?.[1] ?? "" : ""
  const seg = path.split("/").filter((s) => s && s !== "api" && !s.startsWith(":") && !s.startsWith("{"))
  const s = slugOf(seg[0] ?? fallback)
  return s.slice(0, 40)
}

/** Writes (or, with null, clears) the binding of a node. The endpoint is canonicalised; a list or a value gets its data id. Invalid: the board as it was. */
export function setBind(board: Board, nodeId: string, bind: Bind | null): Board {
  const node = board.nodes.find((n) => n.id === nodeId)
  if (!node) return board
  const gora = { ...(node.gora ?? {}) }
  if (bind === null) {
    if (gora.bind === undefined) return board
    delete gora.bind
    return setFields(board, nodeId, { gora })
  }
  const next: Record<string, unknown> = { ...bind }
  if (typeof next.endpoint === "string" && next.endpoint) {
    const c = canonicalEndpointRef(next.endpoint.startsWith("endpoint:") ? next.endpoint : `endpoint:${next.endpoint}`)
    if (!c) return board
    next.endpoint = c
  } else delete next.endpoint
  if ((next.kind === "list" || next.kind === "value") && !next.data) next.data = dataIdOf(next.endpoint as string | undefined, node.name)
  for (const k of Object.keys(next)) if (next[k] === undefined || next[k] === "") delete next[k]
  const r = BindSchema.safeParse(next)
  if (!r.success) return board
  return setFields(board, nodeId, { gora: { ...gora, bind: r.data } })
}

export type BindOp = { op: "set"; node: string; bind: Bind; by?: "owner" | "agent" } | { op: "clear"; node: string } | { op: "apply"; node: string; suggestion: BindSuggestion; by?: "owner" | "agent" }

export function applyBindOp(doc: CanvasDocument, op: BindOp): OpResult {
  const { boardOf } = indexOf(doc)
  const boardId = boardOf.get(op.node)
  if (!boardId) return { ok: false, error: `No node ${op.node}` }
  const board = doc.boards.find((b) => b.header.id === boardId)!
  const bind = op.op === "set" ? ({ ...op.bind, by: op.by ?? "owner" } as Bind) : op.op === "apply" ? ({ ...op.suggestion.bind, by: op.by ?? "owner" } as Bind) : null
  if (bind && !BindSchema.safeParse(bind).success) return { ok: false, error: "bind is not valid: kind is list, value, form, field, call or route" }
  if (bind?.endpoint && !canonicalEndpointRef(bind.endpoint.startsWith("endpoint:") ? bind.endpoint : `endpoint:${bind.endpoint}`)) return { ok: false, error: `"${bind.endpoint}" is not a request: write METHOD /path` }
  const next = setBind(board, op.node, bind)
  return { ok: true, doc: replaceBoard(doc, next), changed: next === board ? [] : [boardId] }
}

// ---- suggestions (propose only) ----
export interface BindSuggestion { node: string; board: string; nodeName: string; bind: Bind; reason: string }

// i18n-ignore: patterns matched against the words of a design, not interface text
const FIELD_NAMES: Array<[RegExp, string]> = [[/e-?mail|почт/i, "email"], [/парол|password/i, "password"], [/телефон|phone|номер/i, "phone"], [/имя|name|фио/i, "name"], [/код|code|otp/i, "code"], [/адрес|address/i, "address"], [/промокод|promo/i, "promo"]]
// i18n-ignore: patterns matched against the words of a design, not interface text
const SUBMIT_TEXT = /заказ|оформ|отправ|войти|получить код|сохранить|создать|добавить в корзину|в корзину|оплат|submit|send|order|save|sign in|log in|create|checkout|pay/i

export interface SuggestOptions {
  /** Request keys the structure knows (code and plan): a list is matched to one by its name. */
  endpoints?: readonly string[]
}

/** The word a name suggests as a resource: `Заказы` -> `zakazy`, `orders` -> `orders`. */
const stem = (s: string): string => slugOf(s).replace(/-/g, "")

/**
 * Proposals from the look of the design. They are never written: the owner or the agent applies one with `applyBindOp`
 * (`{ op: "apply" }`). A repeated component or sibling box is a list; an input-looking box named after a field is a field; a button next
 * to fields, or one that says «Заказать», calls a request. A request that the structure does not have is proposed as planned.
 */
export function suggestBinds(doc: Pick<CanvasDocument, "boards">, opts: SuggestOptions = {}): BindSuggestion[] {
  const out: BindSuggestion[] = []
  const known = opts.endpoints ?? []
  const pick = (word: string, method: string): string | null => {
    const w = stem(word)
    if (!w) return null
    return known.find((k) => k.includes(` /`) && k.split(" ")[0]!.endsWith(method) && stem(k.split(" ")[1] ?? "").includes(w.slice(0, Math.max(4, w.length - 2)))) ?? null
  }
  for (const board of doc.boards) {
    const kids = new Map<string, CanvasNode[]>()
    for (const n of board.nodes) if (n.p) { const l = kids.get(n.p); if (l) l.push(n); else kids.set(n.p, [n]) }
    const bound = new Set(board.nodes.filter((n) => bindOf(n)).map((n) => n.id))
    const fields: CanvasNode[] = []
    for (const n of board.nodes) {
      if (bound.has(n.id) || n.id === board.header.id) continue
      const cs = kids.get(n.id) ?? []
      // a list: three or more siblings of one component, or of one size and one shape
      if ((n.type === "FRAME" || n.type === "GROUP") && cs.length >= 3) {
        const sig = (c: CanvasNode) => (c.type === "INSTANCE" && c.componentId ? `c:${c.componentId}` : `${c.type}:${Math.round(c.w ?? 0)}x${Math.round(c.h ?? 0)}:${(kids.get(c.id) ?? []).length}`)
        const first = sig(cs[0]!)
        if (cs.every((c) => sig(c) === first) && (cs[0]!.type === "INSTANCE" || (kids.get(cs[0]!.id) ?? []).length > 0)) {
          const word = n.name.replace(/[^\p{L}\p{N}]+/gu, " ").trim()
          const ep = pick(word, "GET")
          const planned = ep === null
          const endpoint = ep ?? `endpoint:GET /api/${stem(word) || "items"}`
          out.push({ node: n.id, board: board.header.id, nodeName: n.name, bind: { kind: "list", endpoint, data: dataIdOf(endpoint, word), ...(planned ? { planned: true } : {}), by: "suggest" }, reason: `${cs.length} одинаковых элементов — похоже на список` }) // i18n-ignore: a hint for the owner and the agent
          continue
        }
      }
      // a field: a box that looks like an input and whose name or text names a field
      const hasStroke = (n.strokes?.length ?? 0) > 0
      if ((n.type === "FRAME" || n.type === "RECTANGLE" || n.type === "INSTANCE") && (hasStroke || n.fills?.length) && (n.h ?? 0) >= 32 && (n.h ?? 0) <= 72 && (n.w ?? 0) >= 120) {
        const text = labelOfNode(board, n.id)
        const hit = FIELD_NAMES.find(([re]) => re.test(n.name) || re.test(text))
        if (hit && hasStroke) { fields.push(n); out.push({ node: n.id, board: board.header.id, nodeName: n.name, bind: { kind: "field", field: hit[1], by: "suggest" }, reason: `поле «${text || n.name}»` }) } // i18n-ignore: a hint for the owner and the agent
      }
    }
    // a button: says «Заказать»... or sits on a screen with fields
    for (const n of board.nodes) {
      if (bound.has(n.id) || n.id === board.header.id || fields.includes(n)) continue
      if (!(n.type === "FRAME" || n.type === "INSTANCE" || n.type === "RECTANGLE") || !n.fills?.length || (n.h ?? 0) < 32 || (n.h ?? 0) > 72 || (n.w ?? 0) < 80) continue
      const text = labelOfNode(board, n.id)
      if (!text || !(SUBMIT_TEXT.test(text) && (fields.length > 0 || /заказ|order|checkout|оформ/i.test(text)))) continue // i18n-ignore: pattern matched against the words of a design
      const word = text.replace(/[^\p{L}\p{N}]+/gu, " ").trim()
      const ep = pick(word, "POST")
      const endpoint = ep ?? `endpoint:POST /api/${stem(word.split(" ")[0] ?? "") || "action"}`
      out.push({ node: n.id, board: board.header.id, nodeName: n.name, bind: { kind: "call", endpoint, on: "click", ...(ep ? {} : { planned: true }), by: "suggest" }, reason: fields.length ? `кнопка «${text}» рядом с полями` : `кнопка «${text}»` }) // i18n-ignore: a hint for the owner and the agent
    }
  }
  return out
}

// ---- checks ----
export type LinkFindingId = "links.dangling" | "links.board-unlinked" | "bind.no-endpoint" | "bind.unknown-endpoint" | "bind.list-no-template" | "bind.read-no-states" | "bind.field-no-form" | "bind.form-no-call"
export interface LinkFinding { id: LinkFindingId; severity: "warn" | "hint"; board: string; node: string; message: string; args?: Record<string, string | number> }
export interface CheckContext {
  /** Request keys the server layer knows; null when the project has no server to judge by (nothing is called unknown). */
  endpoints?: ReadonlySet<string> | null
}

export function checkLinks(doc: Pick<CanvasDocument, "boards">, ctx: CheckContext = {}): LinkFinding[] {
  const out: LinkFinding[] = []
  const { boards } = indexOf(doc)
  for (const l of readLinks(doc)) {
    if (l.dangling) out.push({ id: "links.dangling", severity: "warn", board: l.board, node: l.node, message: `"${l.nodeName}" goes to a ${l.do === "scroll" ? "node" : "board"} that is not in the document`, args: { name: l.nodeName } })
    else if (l.toBoard && BOARD_DOS.includes(l.do) && !boards.get(l.toBoard)?.header.screen) out.push({ id: "links.board-unlinked", severity: "hint", board: l.board, node: l.node, message: `"${l.nodeName}" goes to "${boards.get(l.toBoard)?.header.name}", which is not linked to a screen: Схема does not see this transition`, args: { name: l.nodeName, board: boards.get(l.toBoard)?.header.name ?? "" } }) // i18n-ignore: a message for agents (the editor shows its own translated text)
  }
  const binds = readBinds(doc)
  for (const { board, node, nodeName, bind } of binds) {
    const b = boards.get(board)!
    const kids = b.nodes.filter((n) => n.p === node).length
    const needsEndpoint = bind.kind === "list" || bind.kind === "value" || bind.kind === "call"
    if (needsEndpoint && !bind.endpoint) out.push({ id: "bind.no-endpoint", severity: "warn", board, node, message: `"${nodeName}" is bound (${bind.kind}) but names no request`, args: { name: nodeName } })
    if (bind.endpoint && ctx.endpoints && !ctx.endpoints.has(bind.endpoint) && !bind.planned) out.push({ id: "bind.unknown-endpoint", severity: "warn", board, node, message: `"${nodeName}" is bound to ${bind.endpoint}, which neither the code nor the server plan has`, args: { name: nodeName, endpoint: bind.endpoint } })
    if (bind.kind === "list" && kids === 0) out.push({ id: "bind.list-no-template", severity: "warn", board, node, message: `list "${nodeName}" has no element to repeat`, args: { name: nodeName } })
    if ((bind.kind === "list" || bind.kind === "value") && !bind.states?.loading && !bind.states?.empty && !bind.states?.error) out.push({ id: "bind.read-no-states", severity: "hint", board, node, message: `"${nodeName}" reads data and has no loading, empty or error frame`, args: { name: nodeName } })
  }
  const byBoard = new Map<string, BindRef[]>()
  for (const r of binds) { const l = byBoard.get(r.board); if (l) l.push(r); else byBoard.set(r.board, [r]) }
  for (const [board, list] of byBoard) {
    const hasForm = list.some((r) => r.bind.kind === "form")
    const hasCall = list.some((r) => r.bind.kind === "call" || (r.bind.kind === "form" && r.bind.endpoint))
    for (const r of list) {
      if (r.bind.kind === "field" && !hasForm && !hasCall) out.push({ id: "bind.field-no-form", severity: "warn", board, node: r.node, message: `field "${r.nodeName}" has no form or button that sends it`, args: { name: r.nodeName } })
      if (r.bind.kind === "form" && !r.bind.endpoint && !list.some((x) => x.bind.kind === "call")) out.push({ id: "bind.form-no-call", severity: "warn", board, node: r.node, message: `form "${r.nodeName}" has no request to send`, args: { name: r.nodeName } })
    }
  }
  return out
}

// ---- projection onto the screens of «Схема» ----
export const CANVAS_ACTION_PREFIX = "cv-"
const actionIdOf = (nodeId: string): string => `${CANVAS_ACTION_PREFIX}${slugOf(nodeId.replace(/[:;]/g, "-"))}`.slice(0, DESIGN_LIMITS.slug)
const STATE_IDS = ["loading", "empty", "error"] as const

/**
 * The screen file's `actions`, `data` and `states` as the canvas says them, so `deriveLinks`, `findDanglingLinks`, impact, closing and the
 * briefs keep working on the screen file alone. Actions made here carry `el` (the node); they are replaced as a whole on every sync,
 * actions an agent or the owner wrote by hand (no `el`) stay. Only a transition to a board that is linked to a screen is an action
 * (back, close, url and scroll stay on the canvas). The same transition drawn on the phone and the web board of one screen is one action.
 */
export function projectScreen(screen: DesignScreen, doc: Pick<CanvasDocument, "boards">): { screen: DesignScreen; changed: boolean } {
  const mine = doc.boards.filter((b) => b.header.screen === screen.key)
  const boardIds = new Set(mine.map((b) => b.header.id))
  const screenOf = new Map(doc.boards.map((b) => [b.header.id, b.header.screen] as const))
  const boardById = new Map(doc.boards.map((b) => [b.header.id, b] as const))
  const derived: ScreenAction[] = []
  const seen = new Set<string>()
  const ids = new Set<string>()
  const push = (a: ScreenAction, dedupe: string) => {
    if (seen.has(dedupe)) return
    seen.add(dedupe)
    let id = a.id
    for (let n = 2; ids.has(id); n++) id = `${a.id.slice(0, DESIGN_LIMITS.slug - 4)}-${n}`
    ids.add(id)
    derived.push({ ...a, id })
  }
  for (const l of readLinks(doc)) {
    if (!boardIds.has(l.board) || !BOARD_DOS.includes(l.do) || !l.toBoard || l.toBoard === l.board) continue
    const to = screenOf.get(l.toBoard)
    if (!to || to === screen.key) continue
    const label = labelOfNode(boardById.get(l.board)!, l.node)
    push({ id: actionIdOf(l.node), kind: "navigate", ...(label ? { label } : {}), to, mode: l.do === "go" ? "push" : l.do === "replace" ? "replace" : "overlay", el: l.node, trigger: l.on } as ScreenAction, `n|${to}|${l.do}|${l.on}|${label}`)
  }
  const reads: DesignScreen["data"] = []
  const keptStates = screen.states.filter((s) => (s as { by?: string }).by !== "canvas")
  const states = new Set(keptStates.map((s) => s.id as string))
  const stateAdds: DesignScreen["states"] = []
  for (const r of readBinds(doc)) {
    if (!boardIds.has(r.board)) continue
    const bind = r.bind
    const ep = bind.endpoint ? canonicalEndpointRef(bind.endpoint) : null
    if ((bind.kind === "list" || bind.kind === "value") && ep && bind.data && isSlug(bind.data) && !reads.some((d) => d.id === bind.data)) reads.push({ id: bind.data, reads: ep, ...(bind.planned ? { planned: true } : {}), by: "canvas" })
    if ((bind.kind === "call" || (bind.kind === "form" && bind.endpoint)) && ep) {
      const label = labelOfNode(boardById.get(r.board)!, r.node)
      push({ id: actionIdOf(r.node), kind: "mutate", ...(label ? { label } : {}), calls: ep, ...(bind.planned ? { planned: true } : {}), el: r.node, trigger: bind.on ?? "click" } as ScreenAction, `m|${ep}|${label}`)
    }
    for (const st of STATE_IDS) {
      const bid = bind.states?.[st]
      if (bid && boardById.has(bid) && !states.has(st)) { states.add(st); stateAdds.push({ id: st, note: `Кадр «${boardById.get(bid)!.header.name}»`.slice(0, DESIGN_LIMITS.text), by: "canvas" } as DesignScreen["states"][number]) } // i18n-ignore: a note written into the design file
    }
  }
  const kept = screen.actions.filter((a) => !(a as ScreenAction & { el?: string }).el)
  const keptIds = new Set(kept.map((a) => a.id))
  const actions = [...kept, ...derived.filter((a) => !keptIds.has(a.id))].slice(0, DESIGN_LIMITS.actions)
  // reads and states the canvas wrote earlier are rebuilt from the binds now; hand-written ones are never touched or overwritten
  const keptData = screen.data.filter((d) => (d as { by?: string }).by !== "canvas")
  const dataIds = new Set(keptData.map((d) => d.id))
  const data = [...keptData, ...reads.filter((r) => !dataIds.has(r.id))].slice(0, DESIGN_LIMITS.data)
  const next: DesignScreen = { ...screen, actions, data, states: [...keptStates, ...stateAdds].slice(0, DESIGN_LIMITS.states) }
  const changed = JSON.stringify([next.actions, next.data, next.states]) !== JSON.stringify([screen.actions, screen.data, screen.states])
  return { screen: changed ? next : screen, changed }
}
