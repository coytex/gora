/**
 * Where two pictures of a page differ. Pure, on raw pixels (4 bytes each, any channel order): the desktop takes the
 * pictures, this finds the region to outline. Rows that match at the top and at the bottom are trimmed away, so a
 * section added in the middle outlines the section, not everything below it.
 */
import type { ShotBox, ShotRegions } from "../../../shared/preview-results"

export interface Bitmap {
  width: number
  height: number
  /** width × height × 4 bytes */
  data: Uint8Array
}

const TOLERANCE = 24
const BAND_GAP = 24
const MAX_BANDS = 5
const PAD = 6

function rowRange(a: Bitmap, ay: number, b: Bitmap, by: number): { first: number; last: number } | null {
  const width = Math.min(a.width, b.width)
  let first = -1
  let last = -1
  for (let x = 0; x < width; x++) {
    const i = (ay * a.width + x) * 4
    const j = (by * b.width + x) * 4
    const d = Math.abs(a.data[i]! - b.data[j]!) + Math.abs(a.data[i + 1]! - b.data[j + 1]!) + Math.abs(a.data[i + 2]! - b.data[j + 2]!)
    if (d > TOLERANCE) {
      if (first < 0) first = x
      last = x
    }
  }
  if (a.width !== b.width) {
    first = first < 0 ? width : first
    last = Math.max(a.width, b.width) - 1
  }
  return first < 0 ? null : { first, last }
}

function padBox(box: ShotBox, size: { w: number; h: number }): ShotBox {
  const x = Math.max(0, box.x - PAD)
  const y = Math.max(0, box.y - PAD)
  return { x, y, w: Math.min(size.w, box.x + box.w + PAD) - x, h: Math.min(size.h, box.y + box.h + PAD) - y }
}

export function diffRegions(before: Bitmap, after: Bitmap): ShotRegions {
  const beforeSize = { w: before.width, h: before.height }
  const afterSize = { w: after.width, h: after.height }
  const none: ShotRegions = { before: [], after: [], beforeSize, afterSize }
  const common = Math.min(before.height, after.height)
  // Matching rows from the top
  let top = 0
  while (top < common && rowRange(before, top, after, top) === null) top++
  if (top === common && before.height === after.height) return none
  // Matching rows from the bottom (the two pictures aligned at their ends)
  let bottom = 0
  while (bottom < common - top && rowRange(before, before.height - 1 - bottom, after, after.height - 1 - bottom) === null) bottom++

  if (before.height === after.height) {
    const bands: { y0: number; y1: number; x0: number; x1: number }[] = []
    for (let y = top; y < before.height - bottom; y++) {
      const range = rowRange(before, y, after, y)
      if (!range) continue
      const last = bands[bands.length - 1]
      if (last && y - last.y1 <= BAND_GAP) {
        last.y1 = y
        last.x0 = Math.min(last.x0, range.first)
        last.x1 = Math.max(last.x1, range.last)
      } else bands.push({ y0: y, y1: y, x0: range.first, x1: range.last })
    }
    let list = bands
    if (list.length > MAX_BANDS) {
      list = [{ y0: bands[0]!.y0, y1: bands[bands.length - 1]!.y1, x0: Math.min(...bands.map((b) => b.x0)), x1: Math.max(...bands.map((b) => b.x1)) }]
    }
    const boxes = list.map((b) => padBox({ x: b.x0, y: b.y0, w: b.x1 - b.x0 + 1, h: b.y1 - b.y0 + 1 }, afterSize))
    return { ...none, before: boxes, after: boxes }
  }

  // Different heights: one region, from the first changed row to the last one that differs from the end
  const widest = Math.max(before.width, after.width)
  return {
    ...none,
    before: [padBox({ x: 0, y: top, w: widest, h: Math.max(1, before.height - bottom - top) }, beforeSize)],
    after: [padBox({ x: 0, y: top, w: widest, h: Math.max(1, after.height - bottom - top) }, afterSize)],
  }
}
