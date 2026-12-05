/**
 * Geometry of a finished layout, checked the way the owner looks at the map: cards apart, lines around the cards and
 * each on its own way, labels in free space next to the line they name, members under their group's header. Pure;
 * the tests and the screenshot harness share it.
 */
import { absoluteRects, DRAWN_HEADER, type LayoutResult, type LayoutSpecEdge, type LayoutSpecNode, type Pt, type Rect } from "./layout"

export { absoluteRects, DRAWN_HEADER }

const EPS = 0.5
/** Two lines with no end in common that run on one line for at least this long read as one line. */
const SHARED_RUN = 12
/** A line this near to a card it does not end at reads as glued to it. */
const HUG = 8
export const overlaps = (a: Rect, b: Rect, eps = EPS): boolean => a.x < b.x + b.w - eps && b.x < a.x + a.w - eps && a.y < b.y + b.h - eps && b.y < a.y + a.h - eps

/** Does the segment pass through the inside of the box (touching its border does not count)? */
export function segmentHits(a: Pt, b: Pt, r: Rect, eps = EPS): boolean {
  const x0 = r.x + eps, x1 = r.x + r.w - eps, y0 = r.y + eps, y1 = r.y + r.h - eps
  if (x1 <= x0 || y1 <= y0) return false
  // Liang-Barsky
  let t0 = 0, t1 = 1
  const dx = b.x - a.x, dy = b.y - a.y
  for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]] as const) {
    if (p === 0) { if (q <= 0) return false; continue }
    const t = q / p
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t } else { if (t < t0) return false; if (t < t1) t1 = t }
  }
  return t1 - t0 > 1e-9
}

export interface LayoutIssues {
  cardOverlaps: string[]
  membersOutside: string[]
  edgesThroughCards: string[]
  edgesThroughHeaders: string[]
  /** A line through a group neither of its ends is in. */
  edgesThroughGroups: string[]
  /** A line closer than HUG to a card it does not end at. */
  hugging: string[]
  diagonal: string[]
  /** Two lines that share neither their source nor their target run on one line: the map would say what is not true. */
  foreignShared: string[]
  labelOnCard: string[]
  labelOnLabel: string[]
  /** A label box on a line it does not name. */
  labelOnLine: string[]
  /** A label across the border of a group, or inside a group neither end of its line is in. */
  labelOnGroup: string[]
  missing: string[]
  bbox: Rect
}

export function checkLayout(nodes: readonly LayoutSpecNode[], edges: readonly LayoutSpecEdge[], result: LayoutResult): LayoutIssues {
  const { rects, parentOf, containers } = absoluteRects(nodes, result)
  const issues: LayoutIssues = { cardOverlaps: [], membersOutside: [], edgesThroughCards: [], edgesThroughHeaders: [], edgesThroughGroups: [], hugging: [], diagonal: [], foreignShared: [], labelOnCard: [], labelOnLabel: [], labelOnLine: [], labelOnGroup: [], missing: [], bbox: { x: 0, y: 0, w: 0, h: 0 } }
  const ancestors = (id: string): Set<string> => {
    const out = new Set<string>()
    for (let p = parentOf.get(id); p !== undefined; p = parentOf.get(p)) out.add(p)
    return out
  }
  const all = [...rects.keys()]
  const anc = new Map(all.map((id) => [id, ancestors(id)]))
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const a = all[i]!, b = all[j]!
    if (anc.get(a)!.has(b) || anc.get(b)!.has(a)) continue
    if (overlaps(rects.get(a)!, rects.get(b)!)) issues.cardOverlaps.push(`${a} x ${b}`)
  }
  for (const [id, parent] of parentOf) {
    const r = rects.get(id)!, p = rects.get(parent)!
    if (r.x < p.x - EPS || r.x + r.w > p.x + p.w + EPS || r.y + r.h > p.y + p.h + EPS || r.y < p.y + DRAWN_HEADER - EPS) issues.membersOutside.push(`${id} in ${parent}`)
  }
  const cards = all.filter((id) => !containers.has(id))
  const headers = [...containers].map((id) => { const r = rects.get(id)!; return { id, rect: { x: r.x, y: r.y, w: r.w, h: DRAWN_HEADER } } })
  const grown = new Map(cards.map((id) => { const r = rects.get(id)!; return [id, { x: r.x - HUG, y: r.y - HUG, w: r.w + HUG * 2, h: r.h + HUG * 2 }] }))
  const labels: { id: string; rect: Rect }[] = []
  const drawn: { e: LayoutSpecEdge; pts: Pt[]; label?: Rect }[] = []
  for (const e of edges) {
    if (e.from === e.to || !rects.has(e.from) || !rects.has(e.to)) continue
    const routed = result.edges.get(e.id)
    if (!routed || routed.points.length < 2) { issues.missing.push(e.id); continue }
    const pts = routed.points
    drawn.push({ e, pts, label: routed.label })
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!, b = pts[i]!
      if (Math.abs(a.x - b.x) > EPS && Math.abs(a.y - b.y) > EPS) issues.diagonal.push(e.id)
      for (const id of cards) {
        if (id === e.from || id === e.to) continue
        if (segmentHits(a, b, rects.get(id)!)) issues.edgesThroughCards.push(`${e.id} through ${id}`)
        else if (segmentHits(a, b, grown.get(id)!)) issues.hugging.push(`${e.id} by ${id}`)
      }
      for (const h of headers) if (h.id !== e.from && h.id !== e.to && segmentHits(a, b, h.rect)) issues.edgesThroughHeaders.push(`${e.id} through header of ${h.id}`)
      for (const id of containers) if (id !== e.from && id !== e.to && !anc.get(e.from)!.has(id) && !anc.get(e.to)!.has(id) && segmentHits(a, b, rects.get(id)!)) issues.edgesThroughGroups.push(`${e.id} through ${id}`)
    }
    if (e.label && !routed.label) issues.missing.push(`label of ${e.id}`)
    if (routed.label) {
      const label = routed.label
      for (const id of cards) if (overlaps(label, rects.get(id)!)) issues.labelOnCard.push(`${e.id} on ${id}`)
      for (const h of headers) if (overlaps(label, h.rect)) issues.labelOnCard.push(`${e.id} on header of ${h.id}`)
      for (const id of containers) {
        const g = rects.get(id)!
        if (!overlaps(label, g)) continue
        const inside = label.x >= g.x && label.y >= g.y && label.x + label.w <= g.x + g.w && label.y + label.h <= g.y + g.h
        const own = id === e.from || id === e.to || anc.get(e.from)!.has(id) || anc.get(e.to)!.has(id)
        if (!inside || !own) issues.labelOnGroup.push(`${e.id} on ${id}`)
      }
      // lines of one port that say the same share one label: the very same box
      for (const l of labels) if (overlaps(label, l.rect) && !(l.rect.x === label.x && l.rect.y === label.y && l.rect.w === label.w)) issues.labelOnLabel.push(`${e.id} on ${l.id}`)
      labels.push({ id: e.id, rect: label })
    }
  }
  // a label box and the lines it does not name
  const sameBox = (a: Rect | undefined, b: Rect) => !!a && a.x === b.x && a.y === b.y && a.w === b.w
  const seenBox = new Set<string>()
  for (const d of drawn) {
    if (!d.label) continue
    const key = `${d.label.x}:${d.label.y}:${d.label.w}`
    if (seenBox.has(key)) continue
    seenBox.add(key)
    for (const other of drawn) {
      if (sameBox(other.label, d.label)) continue
      // a line of the same card that says the same is named by this label too
      if (d.e.label?.text !== undefined && other.e.label?.text === d.e.label.text && (other.e.from === d.e.from || other.e.to === d.e.to)) continue
      for (let i = 1; i < other.pts.length; i++) if (segmentHits(other.pts[i - 1]!, other.pts[i]!, d.label)) { issues.labelOnLine.push(`label of ${d.e.id} on ${other.e.id}`); break }
    }
  }
  // lines with no end in common on one stretch
  interface Run { flat: boolean; line: number; a: number; b: number }
  const runsOf = (pts: Pt[]): Run[] => {
    const out: Run[] = []
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1]!, q = pts[i]!
      const flat = Math.abs(p.y - q.y) < EPS
      if (!flat && Math.abs(p.x - q.x) >= EPS) continue
      out.push({ flat, line: flat ? p.y : p.x, a: Math.min(flat ? p.x : p.y, flat ? q.x : q.y), b: Math.max(flat ? p.x : p.y, flat ? q.x : q.y) })
    }
    return out
  }
  const runs = drawn.map((d) => runsOf(d.pts))
  for (let i = 0; i < drawn.length; i++) for (let j = i + 1; j < drawn.length; j++) {
    const a = drawn[i]!.e, b = drawn[j]!.e
    if (a.from === b.from || a.to === b.to) continue
    let shared = 0
    for (const r of runs[i]!) for (const s of runs[j]!) if (r.flat === s.flat && Math.abs(r.line - s.line) < 2) shared += Math.max(0, Math.min(r.b, s.b) - Math.max(r.a, s.a))
    if (shared >= SHARED_RUN) issues.foreignShared.push(`${a.id} with ${b.id} for ${Math.round(shared)} px`)
  }
  const top = nodes.map((n) => rects.get(n.id)).filter((r): r is Rect => !!r)
  if (top.length) {
    const x = Math.min(...top.map((r) => r.x)), y = Math.min(...top.map((r) => r.y))
    issues.bbox = { x, y, w: Math.max(...top.map((r) => r.x + r.w)) - x, h: Math.max(...top.map((r) => r.y + r.h)) - y }
  }
  return issues
}

export const issueCount = (i: LayoutIssues): number => Object.values(i).reduce((n: number, v) => n + (Array.isArray(v) ? v.length : 0), 0)
