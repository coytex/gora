/**
 * Layout of a busy map and of a big schema: a plain grid, with no line in it. Pure, synchronous and deterministic.
 *
 * A busy drawing shows its lines only for the card under the pointer (see structure-route), so nothing has to be kept
 * free for them but one street between two columns and one between two rows. Cards stand in columns, top to bottom, in
 * the order they are given: opening a group moves what follows it and never reorders anything. Bands stand side by
 * side (who asks to the left, what is asked to the right) or, in a narrow panel, under each other; a container lays
 * its members out the same way under its header. Of all the column heights and both ways to stand the bands, at the
 * top and inside the containers, the one that shows the drawing biggest in the panel wins.
 */
import { GROUP_HEADER, type LayoutResult, type LayoutSpecNode, type Rect } from "./layout"

export interface GridSpecNode extends LayoutSpecNode {
  /** Bands stand left to right in the order of their numbers (0 when not given). */
  band?: number
  children?: GridSpecNode[]
}
export interface GridOptions {
  /** The room the drawing is shown in, in screen px. */
  width: number
  height: number
}

/** One street runs in the middle of each gap. */
export const GRID_COL_GAP = 24
export const GRID_ROW_GAP = 14
/** Between two bands: wide enough to read as a border. */
const BAND_GAP = 56
const BAND_GAP_DOWN = 34
/** Inside a container: beside its members (a street fits between the border and a member) and under them. */
const PAD_X = 20
const PAD_BOTTOM = 16
/** A container is never narrower than its header needs. */
const MIN_CONTAINER = 210

interface Size { w: number; h: number }

/** Items top to bottom into columns no taller than `cap`; the columns are then evened out without adding one. */
function columns(sizes: readonly Size[], cap: number): number[][] {
  const fill = (limit: number): number[][] => {
    const out: number[][] = []
    let height = 0
    sizes.forEach((s, i) => {
      const last = out[out.length - 1]
      if (last && height + GRID_ROW_GAP + s.h <= limit) { last.push(i); height += GRID_ROW_GAP + s.h }
      else { out.push([i]); height = s.h }
    })
    return out
  }
  const first = fill(cap)
  if (first.length < 2) return first
  const total = sizes.reduce((n, s) => n + s.h + GRID_ROW_GAP, -GRID_ROW_GAP)
  const tallest = Math.max(...sizes.map((s) => s.h))
  let best = first
  for (let limit = Math.max(tallest, Math.ceil(total / first.length)); limit < cap; limit += 12) {
    const tried = fill(limit)
    if (tried.length <= first.length) { best = tried; break }
  }
  return best
}

/** How the bands stand: at the top level and inside the containers, side by side or under each other. */
interface Way { cap: number; top: boolean; inner: boolean }

/** Lays a list out at `origin` (bands side by side or stacked, each in columns); writes the boxes and returns the size taken. */
function block(list: readonly GridSpecNode[], way: Way, stacked: boolean, origin: { x: number; y: number }, out: Map<string, Rect>): Size {
  const bands = [...new Set(list.map((n) => n.band ?? 0))].sort((a, b) => a - b)
  let x = origin.x
  let top = origin.y
  let right = origin.x
  let bottom = origin.y
  bands.forEach((band, b) => {
    const items = list.filter((n) => (n.band ?? 0) === band)
    const sizes = items.map((n) => sizeOf(n, way, out))
    if (b > 0) { if (stacked) { x = origin.x; top = bottom + BAND_GAP_DOWN } else x += BAND_GAP }
    columns(sizes, way.cap).forEach((column, c) => {
      if (c > 0) x += GRID_COL_GAP
      let y = top
      let width = 0
      for (const i of column) {
        const s = sizes[i]!
        out.set(items[i]!.id, { x, y, w: s.w, h: s.h })
        y += s.h + GRID_ROW_GAP
        width = Math.max(width, s.w)
      }
      bottom = Math.max(bottom, y - GRID_ROW_GAP)
      x += width
    })
    right = Math.max(right, x)
  })
  return { w: right - origin.x, h: bottom - origin.y }
}

function sizeOf(node: GridSpecNode, way: Way, out: Map<string, Rect>): Size {
  if (!node.children?.length) return { w: node.w, h: node.h }
  const inner = block(node.children, way, way.inner, { x: PAD_X, y: GROUP_HEADER }, out)
  return { w: Math.max(MIN_CONTAINER, inner.w + PAD_X * 2), h: GROUP_HEADER + inner.h + PAD_BOTTOM }
}

function count(list: readonly GridSpecNode[]): { cards: number; height: number; lowest: number } {
  let cards = 0, height = 0, lowest = Infinity
  const walk = (nodes: readonly GridSpecNode[]) => {
    for (const n of nodes) {
      if (n.children?.length) { walk(n.children); continue }
      cards += 1
      height += n.h + GRID_ROW_GAP
      lowest = Math.min(lowest, n.h)
    }
  }
  walk(list)
  return { cards, height, lowest }
}

/**
 * The grid. Positions are relative to the container for a member, like in `layoutStructure`; `edges` is empty.
 */
export function layoutGrid(nodes: readonly GridSpecNode[], opts: GridOptions): LayoutResult {
  const result: LayoutResult = { nodes: new Map(), edges: new Map() }
  if (!nodes.length) return result
  const { height, lowest } = count(nodes)
  const width = Math.max(opts.width, 120)
  const room = Math.max(opts.height, 120)
  // column heights from two cards to everything in one column
  const caps: number[] = []
  const from = lowest * 2 + GRID_ROW_GAP
  const steps = 36
  for (let i = 0; i <= steps; i++) caps.push(Math.round(from * Math.pow(Math.max(height, from) / from, i / steps)))
  let best: { score: number; shape: number; boxes: Map<string, Rect> } | null = null
  let last = -1
  const banded = (list: readonly GridSpecNode[]): boolean => new Set(list.map((n) => n.band ?? 0)).size > 1
  const nested = (list: readonly GridSpecNode[]): boolean => list.some((n) => !!n.children?.length && (banded(n.children) || nested(n.children)))
  const ways: { top: boolean; inner: boolean }[] = [{ top: false, inner: false }]
  if (banded(nodes)) ways.push({ top: true, inner: false })
  if (nested(nodes)) for (const w of [...ways]) ways.push({ top: w.top, inner: true })
  for (const cap of caps) for (const how of ways) {
    if (cap === last && how === ways[0]) continue
    last = cap
    const boxes = new Map<string, Rect>()
    const size = block(nodes, { cap, ...how }, how.top, { x: 0, y: 0 }, boxes)
    // how big it shows (never more than full size); of two that show the same, the one shaped like the panel
    const score = Math.min(1, width / size.w, room / size.h)
    const shape = -Math.abs(Math.log((size.w / size.h) / (width / room)))
    if (!best || score > best.score + 1e-6 || (Math.abs(score - best.score) <= 1e-6 && shape > best.shape)) best = { score, shape, boxes }
  }
  result.nodes = best!.boxes
  return result
}
