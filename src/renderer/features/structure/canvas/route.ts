/**
 * Lines drawn on demand over a finished layout: the links of a picked card on a busy map, whose layout only routed
 * the bundles. Orthogonal, through the free streets between the cards: a line leaves a card on the side that faces
 * the other one, never passes through a card or the header of a container, and the lines of one card share their way
 * for as long as they can. A* over the sparse grid of street lines; pure and deterministic.
 */
import { DRAWN_HEADER, type Pt, type Rect } from "./layout"

export interface RouteRequest { id: string; from: string; to: string }
export interface RouteOptions {
  /** How far from the cards a street runs, across and down (half the gap of a grid: one street per gap). */
  streetX?: number
  streetY?: number
  /** Lines with no end in common never share a stretch: one that finds no way of its own is left out. */
  apart?: boolean
}

/** A street runs this far from the cards beside it. */
const STREET = 10
/** Nothing is drawn nearer than this to a card the line does not end at. */
const KEEP = 4
const BEND = 26
/** Running along a line that shares neither end costs this much more per stretch: it would read as one line. */
const FOREIGN = 40

const uniq = (values: number[]): number[] => {
  const sorted = values.map((v) => Math.round(v)).sort((a, b) => a - b)
  const out: number[] = []
  for (const v of sorted) if (!out.length || v - out[out.length - 1]! >= 2) out.push(v)
  return out
}
/** Index of the value nearest to `v`. */
const nearest = (list: readonly number[], v: number): number => {
  let lo = 0
  let hi = list.length - 1
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid]! < v) lo = mid + 1; else hi = mid }
  return lo > 0 && Math.abs(list[lo - 1]! - v) <= Math.abs(list[lo]! - v) ? lo - 1 : lo
}

/**
 * Routes every request over the boxes of a layout. `rects` are absolute (see absoluteRects); of a container only the
 * header is in the way. A request whose end is unknown is left out.
 */
export function routeAround(rects: ReadonlyMap<string, Rect>, containers: ReadonlySet<string>, requests: readonly RouteRequest[], opts: RouteOptions = {}): Map<string, Pt[]> {
  const out = new Map<string, Pt[]>()
  const streetX = opts.streetX ?? STREET
  const streetY = opts.streetY ?? STREET + 2
  const keep = Math.min(KEEP, streetX - 2, streetY - 2)
  const boxOf = (id: string): Rect | undefined => {
    const r = rects.get(id)
    return r && containers.has(id) ? { x: r.x, y: r.y, w: r.w, h: DRAWN_HEADER } : r
  }
  const wanted = requests.filter((q) => q.from !== q.to && rects.has(q.from) && rects.has(q.to))
  if (!wanted.length) return out
  const boxes = [...rects.keys()].map((id) => boxOf(id)!)
  const xs = uniq(boxes.flatMap((b) => [b.x - streetX, b.x + b.w + streetX]))
  const ys = uniq([...boxes.flatMap((b) => [b.y - streetY, b.y + b.h + streetY]), ...wanted.flatMap((q) => [boxOf(q.from)!, boxOf(q.to)!].map((b) => b.y + b.h / 2))])
  const nx = xs.length
  const ny = ys.length
  // blocked steps: from (i, j) to the right, and from (i, j) down
  const right = new Uint8Array(nx * ny)
  const down = new Uint8Array(nx * ny)
  const firstAbove = (list: readonly number[], v: number): number => { let lo = 0; let hi = list.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid]! <= v) lo = mid + 1; else hi = mid } return lo }
  for (const b of boxes) {
    const x0 = b.x - keep, x1 = b.x + b.w + keep, y0 = b.y - keep, y1 = b.y + b.h + keep
    const i0 = firstAbove(xs, x0), i1 = firstAbove(xs, x1 - 0.001) // xs[i0..i1-1] lie inside (x0, x1)
    const j0 = firstAbove(ys, y0), j1 = firstAbove(ys, y1 - 0.001)
    // a step to the right on a row inside the box, whose stretch reaches into it
    for (let j = j0; j < j1; j++) for (let i = Math.max(0, i0 - 1); i < Math.min(nx - 1, i1); i++) right[j * nx + i] = 1
    for (let i = i0; i < i1; i++) for (let j = Math.max(0, j0 - 1); j < Math.min(ny - 1, j1); j++) down[j * nx + i] = 1
  }
  /** Who runs on a stretch: `2 * node + (0: to the right, 1: down)` → the ends of the lines there. */
  const used = new Map<number, Set<string>>()
  const size = nx * ny * 2
  const dist = new Float64Array(size)
  const prev = new Int32Array(size)
  const stamp = new Int32Array(size)
  const closed = new Int32Array(size)
  let round = 0
  // the lines of one card one after another: they find each other's way
  const order = [...wanted].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0))
  for (const q of order) {
    const a = boxOf(q.from)!
    const b = boxOf(q.to)!
    // the side that faces the other card; both on the right when one stands over the other
    const aRight = a.x + a.w <= b.x || !(b.x + b.w <= a.x)
    const bLeft = a.x + a.w <= b.x
    const start = { x: aRight ? a.x + a.w : a.x, y: a.y + a.h / 2 }
    const end = { x: bLeft ? b.x : b.x + b.w, y: b.y + b.h / 2 }
    const si = nearest(xs, start.x + (aRight ? streetX : -streetX))
    const sj = nearest(ys, start.y)
    const ti = nearest(xs, end.x + (bLeft ? -streetX : streetX))
    const tj = nearest(ys, end.y)
    // (two street lines nearer than 2 px are one: the stub follows it)
    if (Math.abs(ys[sj]! - start.y) < 3) start.y = ys[sj]!
    if (Math.abs(ys[tj]! - end.y) < 3) end.y = ys[tj]!
    const mine = [`s:${q.from}`, `t:${q.to}`]
    const stepCost = (key: number, length: number): number => {
      const on = used.get(key)
      if (!on) return length
      return on.has(mine[0]!) || on.has(mine[1]!) ? length * 0.999 : opts.apart ? Infinity : length + FOREIGN
    }
    round += 1
    // binary heap of [cost + guess, state]
    const heapF: number[] = []
    const heapS: number[] = []
    const push = (f: number, s: number) => {
      let i = heapF.length
      heapF.push(f); heapS.push(s)
      while (i > 0) { const p = (i - 1) >> 1; if (heapF[p]! <= f) break; heapF[i] = heapF[p]!; heapS[i] = heapS[p]!; i = p }
      heapF[i] = f; heapS[i] = s
    }
    const pop = (): number => {
      const top = heapS[0]!
      const f = heapF.pop()!
      const s = heapS.pop()!
      const n = heapF.length
      if (n) {
        let i = 0
        for (;;) { let c = i * 2 + 1; if (c >= n) break; if (c + 1 < n && heapF[c + 1]! < heapF[c]!) c += 1; if (heapF[c]! >= f) break; heapF[i] = heapF[c]!; heapS[i] = heapS[c]!; i = c }
        heapF[i] = f; heapS[i] = s
      }
      return top
    }
    const guess = (i: number, j: number) => Math.abs(xs[i]! - xs[ti]!) + Math.abs(ys[j]! - ys[tj]!)
    const visit = (state: number, cost: number, from: number, i: number, j: number) => {
      if (cost === Infinity || (stamp[state] === round && dist[state]! <= cost)) return
      stamp[state] = round
      dist[state] = cost
      prev[state] = from
      push(cost + guess(i, j), state)
    }
    // state: 2 * node + (0: arrived level, 1: arrived upright); the line leaves the card level
    const first = (sj * nx + si) * 2
    visit(first, 0, -1, si, sj)
    let goal = -1
    while (heapF.length) {
      const state = pop()
      if (closed[state] === round) continue
      closed[state] = round
      const node = state >> 1
      const upright = state & 1
      const i = node % nx
      const j = (node - i) / nx
      const cost = dist[state]!
      if (i === ti && j === tj) { if (!upright) { goal = state; break } visit(node * 2, cost + BEND, state, i, j); continue }
      // level
      if (i + 1 < nx && !right[node]) visit((node + 1) * 2, cost + stepCost(node * 2, xs[i + 1]! - xs[i]!) + (upright ? BEND : 0), state, i + 1, j)
      if (i > 0 && !right[node - 1]) visit((node - 1) * 2, cost + stepCost((node - 1) * 2, xs[i]! - xs[i - 1]!) + (upright ? BEND : 0), state, i - 1, j)
      // upright
      if (j + 1 < ny && !down[node]) visit((node + nx) * 2 + 1, cost + stepCost(node * 2 + 1, ys[j + 1]! - ys[j]!) + (upright ? 0 : BEND), state, i, j + 1)
      if (j > 0 && !down[node - nx]) visit((node - nx) * 2 + 1, cost + stepCost((node - nx) * 2 + 1, ys[j]! - ys[j - 1]!) + (upright ? 0 : BEND), state, i, j - 1)
    }
    const points: Pt[] = []
    if (goal >= 0) {
      const walk: number[] = []
      for (let s = goal; s !== -1; s = prev[s]!) walk.push(s >> 1)
      walk.reverse()
      for (let k = 0; k < walk.length; k++) {
        const node = walk[k]!
        const i = node % nx
        points.push({ x: xs[i]!, y: ys[(node - i) / nx]! })
        const next = walk[k + 1]
        if (next === undefined || next === node) continue
        const key = next === node + 1 ? node * 2 : next === node - 1 ? next * 2 : next === node + nx ? node * 2 + 1 : next * 2 + 1
        const on = used.get(key) ?? new Set<string>()
        on.add(mine[0]!); on.add(mine[1]!)
        used.set(key, on)
      }
    } else if (opts.apart) {
      continue
    } else {
      // no way through (it never should happen: the streets around the map are always free): a plain elbow
      points.push({ x: xs[si]!, y: start.y }, { x: xs[si]!, y: end.y })
    }
    // the stubs at the cards stay level
    const line: Pt[] = [start, { x: points[0]!.x, y: start.y }, ...points, { x: points[points.length - 1]!.x, y: end.y }, end]
    out.set(q.id, tidy(line))
  }
  return out
}

/** Drops doubled points and the points on a straight run. */
function tidy(points: Pt[]): Pt[] {
  const out: Pt[] = []
  for (const p of points) {
    const a = out[out.length - 2]
    const b = out[out.length - 1]
    if (b && Math.abs(b.x - p.x) < 0.01 && Math.abs(b.y - p.y) < 0.01) continue
    if (a && b && ((Math.abs(a.x - b.x) < 0.01 && Math.abs(b.x - p.x) < 0.01) || (Math.abs(a.y - b.y) < 0.01 && Math.abs(b.y - p.y) < 0.01))) out[out.length - 1] = p
    else out.push(p)
  }
  return out
}
