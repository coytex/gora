/** Where a coach mark sits next to its element; pure, so it is tested without a layout engine. */
export interface Box { left: number; top: number; width: number; height: number }
export interface Placement { left: number; top: number; side: "right" | "left" | "below" | "above" | "center" }

const GAP = 12
const MARGIN = 8

export function placeCoachCard(target: Box | null, viewport: { width: number; height: number }, card: { width: number; height: number }): Placement {
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, Math.max(min, max)))
  const centered: Placement = { left: Math.round((viewport.width - card.width) / 2), top: Math.round((viewport.height - card.height) / 2), side: "center" }
  if (!target || target.width <= 0 || target.height <= 0) return centered
  const fitsX = (left: number) => left >= MARGIN && left + card.width <= viewport.width - MARGIN
  const fitsY = (top: number) => top >= MARGIN && top + card.height <= viewport.height - MARGIN
  const midY = clamp(target.top + target.height / 2 - card.height / 2, MARGIN, viewport.height - card.height - MARGIN)
  const midX = clamp(target.left + target.width / 2 - card.width / 2, MARGIN, viewport.width - card.width - MARGIN)
  const right = target.left + target.width + GAP
  if (fitsX(right)) return { left: Math.round(right), top: Math.round(midY), side: "right" }
  const left = target.left - GAP - card.width
  if (fitsX(left)) return { left: Math.round(left), top: Math.round(midY), side: "left" }
  const above = target.top - GAP - card.height
  if (fitsY(above)) return { left: Math.round(midX), top: Math.round(above), side: "above" }
  const below = target.top + target.height + GAP
  if (fitsY(below)) return { left: Math.round(midX), top: Math.round(below), side: "below" }
  return centered
}
