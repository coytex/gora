import type { Box } from "../../../../../shared/design-canvas/geometry"

/** A distance shown while a box is dragged: a line between the box and its nearest neighbour (or the frame's edge) with the length. */
export interface Mark { x1: number; y1: number; x2: number; y2: number; label: string }
const EPS = 0.01
const fmt = (d: number): string => String(Math.round(d * 10) / 10)

/**
 * The gaps around a box, in the units of the boxes: to the nearest box on each side that overlaps it along the other axis; where
 * there is none, to the frame's own edge. Gaps of zero (touching) are left out.
 */
export function distanceMarks(b: Box, others: readonly Box[], frame: Box): Mark[] {
  const out: Mark[] = []
  const overlapY = (o: Box) => o.y < b.y + b.h - EPS && o.y + o.h > b.y + EPS
  const overlapX = (o: Box) => o.x < b.x + b.w - EPS && o.x + o.w > b.x + EPS
  const midY = (o: Box) => (Math.max(o.y, b.y) + Math.min(o.y + o.h, b.y + b.h)) / 2
  const midX = (o: Box) => (Math.max(o.x, b.x) + Math.min(o.x + o.w, b.x + b.w)) / 2
  const right = b.x + b.w, bottom = b.y + b.h
  const side = (dir: "r" | "l" | "d" | "u") => {
    let best: { gap: number; o: Box } | null = null
    for (const o of others) {
      const gap = dir === "r" ? o.x - right : dir === "l" ? b.x - (o.x + o.w) : dir === "d" ? o.y - bottom : b.y - (o.y + o.h)
      if (gap < -EPS) continue
      if ((dir === "r" || dir === "l" ? !overlapY(o) : !overlapX(o))) continue
      if (!best || gap < best.gap) best = { gap, o }
    }
    if (best) {
      const { gap, o } = best
      if (gap <= EPS) return
      if (dir === "r") { const y = midY(o); out.push({ x1: right, y1: y, x2: o.x, y2: y, label: fmt(gap) }) }
      else if (dir === "l") { const y = midY(o); out.push({ x1: o.x + o.w, y1: y, x2: b.x, y2: y, label: fmt(gap) }) }
      else if (dir === "d") { const x = midX(o); out.push({ x1: x, y1: bottom, x2: x, y2: o.y, label: fmt(gap) }) }
      else { const x = midX(o); out.push({ x1: x, y1: o.y + o.h, x2: x, y2: b.y, label: fmt(gap) }) }
      return
    }
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2
    if (dir === "r") { const g = frame.x + frame.w - right; if (g > EPS) out.push({ x1: right, y1: cy, x2: frame.x + frame.w, y2: cy, label: fmt(g) }) }
    else if (dir === "l") { const g = b.x - frame.x; if (g > EPS) out.push({ x1: frame.x, y1: cy, x2: b.x, y2: cy, label: fmt(g) }) }
    else if (dir === "d") { const g = frame.y + frame.h - bottom; if (g > EPS) out.push({ x1: cx, y1: bottom, x2: cx, y2: frame.y + frame.h, label: fmt(g) }) }
    else { const g = b.y - frame.y; if (g > EPS) out.push({ x1: cx, y1: frame.y, x2: cx, y2: b.y, label: fmt(g) }) }
  }
  side("r"); side("l"); side("d"); side("u")
  return out
}
