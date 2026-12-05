/**
 * Structural edits of a board, pure (a board in, a board out; the same board when nothing changes): delete, duplicate, copy and
 * paste, group and ungroup, reorder and reparent, align, new shapes. A board is a flat node list in drawing order with a parent
 * pointer `p`; every edit works on the children lists and writes the list back in depth-first order, so a subtree stays together.
 * The instance children an instance draws from its component (`I<id>;<id>`) are not in the file and never take part here.
 */
import type { Box } from "../../../../../shared/design-canvas/geometry"
import { treeOf, type Board, type CanvasNode, type NodeType } from "../../../../../shared/design-canvas/model"

export const isVirtualId = (id: string): boolean => id.startsWith("I") && id.includes(";")
export const FLOW_MODES: ReadonlySet<string> = new Set(["HORIZONTAL", "VERTICAL", "GRID"])
/** A node whose children take the place its layout gives them (an auto-layout frame). */
export const isFlowNode = (n: CanvasNode | undefined): boolean => !!n && FLOW_MODES.has(n.layoutMode ?? "NONE")
/** What a child may be dropped into: frames, groups, sections and components (an instance's children come from its component). */
export const canHold = (n: CanvasNode | undefined): boolean => !!n && (n.type === "FRAME" || n.type === "GROUP" || n.type === "SECTION" || n.type === "COMPONENT")
const round2 = (v: number): number => Math.round(v * 100) / 100

type Kids = Map<string, CanvasNode[]>
const kidsOf = (board: Board): Kids => {
  const t = treeOf(board)
  const out: Kids = new Map()
  for (const [k, v] of t.children) out.set(k, [...v])
  return out
}
function flatten(board: Board, kids: Kids): Board {
  const out: CanvasNode[] = []
  const walk = (n: CanvasNode, depth: number) => { out.push(n); if (depth < 400) for (const c of kids.get(n.id) ?? []) walk(c, depth + 1) }
  walk(board.nodes[0]!, 0)
  return { ...board, nodes: out }
}
const rootId = (board: Board): string => board.nodes[0]!.id

/** The ids of everything below a node. */
export function descendantsOf(board: Board, id: string): Set<string> {
  const kids = kidsOf(board)
  const out = new Set<string>()
  const walk = (i: string) => { for (const c of kids.get(i) ?? []) { out.add(c.id); walk(c.id) } }
  walk(id)
  return out
}

/** The selected ids that make sense for a structural edit: real, not the root, and not below another selected node. In drawing order. */
export function topLevelIds(board: Board, ids: readonly string[]): string[] {
  const want = new Set(ids.filter((i) => !isVirtualId(i) && i !== rootId(board)))
  const t = treeOf(board)
  const covered = (id: string): boolean => {
    let p = t.byId.get(id)?.p
    for (let i = 0; p !== undefined && i < 400; i++) { if (want.has(p)) return true; p = t.byId.get(p)?.p }
    return false
  }
  return board.nodes.filter((n) => want.has(n.id) && !covered(n.id)).map((n) => n.id)
}

/** A short id that is not used in the board. */
export function newId(board: Board, taken: ReadonlySet<string> = new Set()): string {
  const used = new Set([...board.nodes.map((n) => n.id), ...taken])
  for (let i = 0; i < 1000; i++) {
    const id = `g${Math.random().toString(36).slice(2, 8)}`
    if (!used.has(id)) return id
  }
  return `g${Date.now().toString(36)}`
}

// ---- delete ----
export function deleteNodes(board: Board, ids: readonly string[]): Board {
  const roots = topLevelIds(board, ids)
  if (roots.length === 0) return board
  const gone = new Set<string>()
  for (const id of roots) { gone.add(id); for (const d of descendantsOf(board, id)) gone.add(d) }
  return { ...board, nodes: board.nodes.filter((n) => !gone.has(n.id)) }
}

// ---- duplicate, copy, paste ----
export interface Clip { v: 1; parent: string; nodes: CanvasNode[]; roots: string[] }

function cloneSubtrees(board: Board, roots: readonly string[], taken: Set<string>): { nodes: CanvasNode[]; map: Map<string, string> } {
  const kids = kidsOf(board)
  const map = new Map<string, string>()
  const pairs: Array<{ old: CanvasNode; copy: CanvasNode }> = []
  const walk = (n: CanvasNode) => {
    const id = newId(board, taken)
    taken.add(id)
    map.set(n.id, id)
    pairs.push({ old: n, copy: { ...n, id } })
    for (const c of kids.get(n.id) ?? []) walk(c)
  }
  const byId = treeOf(board).byId
  for (const r of roots) { const n = byId.get(r); if (n) walk(n) }
  return { nodes: pairs.map(({ old, copy }) => (old.p !== undefined && map.has(old.p) ? { ...copy, p: map.get(old.p)! } : copy)), map }
}

/** Copies of the nodes (and everything below) placed right above the originals, moved by `offset` unless their parent lays them out. Returns the new ids. */
export function duplicateNodes(board: Board, ids: readonly string[], offset = { x: 10, y: 10 }): { board: Board; ids: string[] } {
  const roots = topLevelIds(board, ids)
  if (roots.length === 0) return { board, ids: [] }
  const t = treeOf(board)
  const kids = kidsOf(board)
  const taken = new Set<string>()
  const made: string[] = []
  for (const r of roots) {
    const orig = t.byId.get(r)!
    const { nodes, map } = cloneSubtrees(board, [r], taken)
    const parent = t.byId.get(orig.p!)
    const moves = !isFlowNode(parent) || orig.layoutPositioning === "ABSOLUTE"
    const head = nodes[0]!
    nodes[0] = { ...head, ...(moves && (offset.x || offset.y) ? { x: round2((orig.x ?? 0) + offset.x), y: round2((orig.y ?? 0) + offset.y) } : {}) }
    const list = kids.get(orig.p!) ?? []
    const at = list.findIndex((c) => c.id === r)
    list.splice(at + 1, 0, nodes[0]!)
    kids.set(orig.p!, list)
    for (const n of nodes.slice(1)) { const l = kids.get(n.p!) ?? []; l.push(n); kids.set(n.p!, l) }
    made.push(map.get(r)!)
  }
  return { board: flatten(board, kids), ids: made }
}

export function copyNodes(board: Board, ids: readonly string[]): Clip | null {
  const roots = topLevelIds(board, ids)
  if (roots.length === 0) return null
  const kids = kidsOf(board)
  const byId = treeOf(board).byId
  const nodes: CanvasNode[] = []
  const walk = (n: CanvasNode) => { nodes.push(n); for (const c of kids.get(n.id) ?? []) walk(c) }
  for (const r of roots) walk(byId.get(r)!)
  return { v: 1, parent: byId.get(roots[0]!)!.p!, nodes, roots }
}

/** Puts a clip into `parentId` (the root when it is gone or cannot hold). A paste into the parent it came from is moved a little so it does not hide the original. */
export function pasteNodes(board: Board, clip: Clip, parentId: string | undefined, offset = { x: 10, y: 10 }): { board: Board; ids: string[] } {
  const t = treeOf(board)
  const asked = parentId !== undefined ? t.byId.get(parentId) : undefined
  const target: CanvasNode = asked && canHold(asked) && !isVirtualId(asked.id) ? asked : board.nodes[0]!
  const taken = new Set<string>()
  const map = new Map<string, string>()
  for (const n of clip.nodes) { const id = newId(board, taken); taken.add(id); map.set(n.id, id) }
  const kids = kidsOf(board)
  const flow = isFlowNode(target)
  const sameParent = target.id === clip.parent
  const made: string[] = []
  for (const n of clip.nodes) {
    const isRoot = clip.roots.includes(n.id)
    const copy: CanvasNode = { ...n, id: map.get(n.id)!, p: isRoot ? target.id : map.get(n.p!) ?? target.id }
    if (isRoot) {
      if (sameParent && !flow && (offset.x || offset.y)) { copy.x = round2((n.x ?? 0) + offset.x); copy.y = round2((n.y ?? 0) + offset.y) }
      made.push(copy.id)
    }
    const list = kids.get(copy.p!) ?? []
    list.push(copy)
    kids.set(copy.p!, list)
  }
  return { board: flatten(board, kids), ids: made }
}

// ---- reorder and reparent ----
/**
 * Moves nodes into `parentId` at `index` among that parent's children (drawing order, bottom first; counted without the moved ones;
 * default: on top). `abs` (the boxes the browser laid out) keeps a node where it is on the board when its parent changes.
 */
export function moveNodes(board: Board, ids: readonly string[], parentId: string, index?: number, abs?: ReadonlyMap<string, Box>): Board {
  const roots = topLevelIds(board, ids)
  const t = treeOf(board)
  const parent = t.byId.get(parentId)
  if (roots.length === 0 || !canHold(parent) || isVirtualId(parentId)) return board
  const banned = new Set<string>(roots)
  for (const r of roots) for (const d of descendantsOf(board, r)) banned.add(d)
  if (banned.has(parentId)) return board
  const kids = kidsOf(board)
  const moved: CanvasNode[] = []
  for (const r of roots) {
    const n = t.byId.get(r)!
    const old = kids.get(n.p!) ?? []
    kids.set(n.p!, old.filter((c) => c.id !== r))
    let next: CanvasNode = n.p === parentId ? n : { ...n, p: parentId }
    if (n.p !== parentId && abs && !isFlowNode(parent)) {
      const own = abs.get(r), into = abs.get(parentId)
      if (own && into) next = { ...next, x: round2(own.x - into.x), y: round2(own.y - into.y) }
    }
    moved.push(next)
  }
  const list = kids.get(parentId) ?? []
  const at = index === undefined ? list.length : Math.max(0, Math.min(list.length, index))
  list.splice(at, 0, ...moved)
  kids.set(parentId, list)
  const out = flatten(board, kids)
  const same = out.nodes.length === board.nodes.length && out.nodes.every((n, i) => n === board.nodes[i])
  return same ? board : out
}

/** One step up or down in the drawing order among the siblings (`+1` is towards the top). */
export function shiftOrder(board: Board, ids: readonly string[], dir: 1 | -1): Board {
  const roots = topLevelIds(board, ids)
  if (roots.length === 0) return board
  const t = treeOf(board)
  const first = t.byId.get(roots[0]!)!
  const sibs = (t.children.get(first.p!) ?? []).map((n) => n.id)
  const picked = roots.filter((r) => t.byId.get(r)!.p === first.p)
  const idx = picked.map((r) => sibs.indexOf(r))
  const lo = Math.min(...idx), hi = Math.max(...idx)
  const rest = sibs.filter((s) => !picked.includes(s))
  const target = dir > 0 ? Math.min(rest.length, hi + 1 - picked.length + 1) : Math.max(0, lo - 1)
  return moveNodes(board, picked, first.p!, target)
}

// ---- group ----
const boxOf = (n: CanvasNode): Box => ({ x: n.x ?? 0, y: n.y ?? 0, w: n.w ?? 0, h: n.h ?? 0 })
export function unionOf(boxes: readonly Box[]): Box {
  const x0 = Math.min(...boxes.map((b) => b.x)), y0 = Math.min(...boxes.map((b) => b.y))
  const x1 = Math.max(...boxes.map((b) => b.x + b.w)), y1 = Math.max(...boxes.map((b) => b.y + b.h))
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/** Wraps nodes of one parent (not an auto-layout) in a group that fits them. Returns the group's id. */
export function groupNodes(board: Board, ids: readonly string[], name: string): { board: Board; id: string | null } {
  const roots = topLevelIds(board, ids)
  const t = treeOf(board)
  if (roots.length === 0) return { board, id: null }
  const parentId = t.byId.get(roots[0]!)!.p!
  const parent = t.byId.get(parentId)
  if (isFlowNode(parent) || roots.some((r) => t.byId.get(r)!.p !== parentId)) return { board, id: null }
  const nodes = roots.map((r) => t.byId.get(r)!)
  const u = unionOf(nodes.map(boxOf))
  const gid = newId(board)
  const kids = kidsOf(board)
  const list = kids.get(parentId) ?? []
  const top = Math.max(...roots.map((r) => list.findIndex((c) => c.id === r)))
  const rest = list.filter((c) => !roots.includes(c.id))
  const at = Math.max(0, top - (roots.length - 1))
  const group: CanvasNode = { id: gid, type: "GROUP", name, p: parentId, x: round2(u.x), y: round2(u.y), w: round2(u.w), h: round2(u.h) }
  rest.splice(at, 0, group)
  kids.set(parentId, rest)
  kids.set(gid, nodes.map((n) => ({ ...n, p: gid, x: round2((n.x ?? 0) - u.x), y: round2((n.y ?? 0) - u.y) })))
  return { board: flatten(board, kids), id: gid }
}

/** Takes a group (or a plain frame) apart: its children go up one level, keeping their place on the board. */
export function ungroupNode(board: Board, id: string): { board: Board; ids: string[] } {
  const t = treeOf(board)
  const g = t.byId.get(id)
  if (!g || g.p === undefined || (g.type !== "GROUP" && g.type !== "FRAME") || isVirtualId(id) || (g.rotation ?? 0) !== 0 || g.flip) return { board, ids: [] }
  const parent = t.byId.get(g.p)
  if (isFlowNode(parent) || isFlowNode(g)) return { board, ids: [] }
  const kids = kidsOf(board)
  const inner = (kids.get(id) ?? []).map((n) => ({ ...n, p: g.p, x: round2((n.x ?? 0) + (g.x ?? 0)), y: round2((n.y ?? 0) + (g.y ?? 0)) }))
  const list = kids.get(g.p) ?? []
  const at = list.findIndex((c) => c.id === id)
  list.splice(at, 1, ...inner)
  kids.set(g.p, list)
  kids.delete(id)
  for (const n of inner) { const l = kids.get(n.id); if (l) kids.set(n.id, l.map((c) => ({ ...c, p: n.id }))) }
  return { board: flatten(board, kids), ids: inner.map((n) => n.id) }
}

// ---- new shapes ----
export type ShapeKind = "FRAME" | "RECTANGLE" | "ELLIPSE" | "TEXT"
export function makeNode(kind: ShapeKind, box: Box, name: string, id: string, parentId: string): CanvasNode {
  const base = { id, name, p: parentId, x: round2(box.x), y: round2(box.y), w: Math.max(1, round2(box.w)), h: Math.max(1, round2(box.h)) }
  const type: NodeType = kind
  if (kind === "TEXT") return { ...base, type, w: Math.max(8, base.w), h: Math.max(8, base.h), characters: name, fills: [{ type: "SOLID", color: "$fg" }], style: { fontFamily: "PT Sans", fontSize: 16, fontWeight: 400, textAutoResize: "WIDTH_AND_HEIGHT", textAlignHorizontal: "LEFT" } } as CanvasNode
  if (kind === "FRAME") return { ...base, type, fills: [{ type: "SOLID", color: "#ffffff" }], clipsContent: true } as CanvasNode
  return { ...base, type, fills: [{ type: "SOLID", color: "#d9dce3" }] } as CanvasNode
}
export function insertNode(board: Board, node: CanvasNode): Board {
  const t = treeOf(board)
  if (!t.byId.has(node.p ?? "") || t.byId.has(node.id)) return board
  const kids = kidsOf(board)
  kids.set(node.p!, [...(kids.get(node.p!) ?? []), node])
  return flatten(board, kids)
}

// ---- names ----
export function renameNode(board: Board, id: string, name: string): Board {
  const clean = name.trim().slice(0, 200)
  if (!clean || isVirtualId(id)) return board
  let hit = false
  const nodes = board.nodes.map((n) => { if (n.id !== id || n.name === clean) return n; hit = true; return { ...n, name: clean } })
  return hit ? { ...board, nodes } : board
}

// ---- align ----
export type AlignHow = "left" | "hcenter" | "right" | "top" | "vcenter" | "bottom"
/** Aligns nodes of one parent to each other (a single node: to its parent). Auto-layout children keep the layout's places. */
export function alignNodes(board: Board, ids: readonly string[], how: AlignHow): Board {
  const roots = topLevelIds(board, ids)
  const t = treeOf(board)
  if (roots.length === 0) return board
  const parentId = t.byId.get(roots[0]!)!.p!
  const parent = t.byId.get(parentId)!
  if (isFlowNode(parent) || roots.some((r) => t.byId.get(r)!.p !== parentId)) return board
  const nodes = roots.map((r) => t.byId.get(r)!)
  if (nodes.some((n) => (n.rotation ?? 0) !== 0)) return board
  const frame: Box = roots.length === 1 ? { x: 0, y: 0, w: parent.w ?? 0, h: parent.h ?? 0 } : unionOf(nodes.map(boxOf))
  const set = new Map<string, { x?: number; y?: number }>()
  for (const n of nodes) {
    const b = boxOf(n)
    if (how === "left") set.set(n.id, { x: frame.x })
    else if (how === "right") set.set(n.id, { x: frame.x + frame.w - b.w })
    else if (how === "hcenter") set.set(n.id, { x: frame.x + (frame.w - b.w) / 2 })
    else if (how === "top") set.set(n.id, { y: frame.y })
    else if (how === "bottom") set.set(n.id, { y: frame.y + frame.h - b.h })
    else set.set(n.id, { y: frame.y + (frame.h - b.h) / 2 })
  }
  let changed = false
  const out = board.nodes.map((n) => {
    const s = set.get(n.id)
    if (!s) return n
    const x = s.x === undefined ? n.x : round2(s.x), y = s.y === undefined ? n.y : round2(s.y)
    if (x === n.x && y === n.y) return n
    changed = true
    return { ...n, ...(x !== undefined ? { x } : {}), ...(y !== undefined ? { y } : {}) }
  })
  return changed ? { ...board, nodes: out } : board
}

/** An approval is of the board as it was approved: the first change after it takes the approval back (the board is a draft again). */
export function revokeApproval(prev: Board, next: Board): Board {
  if (prev.header.status !== "approved" || next.header.status !== "approved") return next
  const sameNodes = prev.nodes.length === next.nodes.length && prev.nodes.every((n, i) => n === next.nodes[i])
  return sameNodes ? next : { ...next, header: { ...next.header, status: "draft" } }
}
