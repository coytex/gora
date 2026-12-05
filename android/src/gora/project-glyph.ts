/**
 * A project's generated mark: a small abstract composition on a rounded square, derived only from a seed (the project id, which
 * survives renames). Pure and deterministic; desktop and mobile carry an identical copy of this file with the same test vectors so a
 * project looks the same on both. Geometry lives in a 100 x 100 box; circles and paths only, so any renderer can draw it.
 */

export interface GlyphCircle { kind: "circle"; cx: number; cy: number; r: number; fill: string }
export interface GlyphPath { kind: "path"; d: string; fill: string }
export type GlyphShape = GlyphCircle | GlyphPath
/** `layout` is which of the eight compositions the seed picked (0 to 7). */
export interface Glyph { background: string; layout: number; shapes: GlyphShape[] }

/** Side of the box the shapes are drawn in, and the corner radius of the tile (a share of it). */
export const GLYPH_BOX = 100
export const GLYPH_CORNER = 24

/** Background first, then the four colours the shapes take from. Calm, a little earthy, readable on dark and light surfaces. */
export const GLYPH_PALETTES: ReadonlyArray<readonly [string, string, string, string, string]> = [
  ["#1F4E5A", "#F2C14E", "#EFE8D8", "#7FB7A4", "#D9694A"],
  ["#C4573A", "#F6E6CC", "#2B2A33", "#EFA66B", "#2F6F73"],
  ["#243B6B", "#F0B27A", "#E3EAF5", "#6E9BD1", "#C95F4A"],
  ["#6F8F72", "#F7F0E0", "#2C4A3A", "#E0AA62", "#F0C9A8"],
  ["#E4D3B4", "#2C3E50", "#C8553D", "#6F9A9B", "#F7F1E3"],
  ["#74303F", "#F3DAC4", "#DB8F73", "#2E2630", "#A9BFA8"],
  ["#2A2E35", "#E9C46A", "#5FA8A0", "#E07B5F", "#E6E1D6"],
  ["#5B6A38", "#F3EAD0", "#D8A649", "#26332A", "#C9D6AE"],
  ["#4A6482", "#F5ECDD", "#E3A85B", "#1E2B3A", "#B9CDE0"],
  ["#D6836B", "#FBEFE3", "#364657", "#2F6F63", "#F0C987"],
  ["#D9A441", "#2A3B4D", "#F8EDD6", "#B5533C", "#6E9C8D"],
  ["#BAD6C8", "#1F3B4D", "#E8A47A", "#4F8C79", "#F6F0E2"],
  ["#A6BED4", "#1F2E45", "#F4E8D2", "#D97B61", "#5E86A8"],
  ["#23473A", "#E8D7B2", "#DB8E60", "#92BC9A", "#F2EBDD"],
  ["#1E2A44", "#E7E2D6", "#CB5A42", "#8EA9C6", "#E2B25E"],
  ["#8A8F98", "#F4EFE6", "#2D3540", "#A8512B", "#E3EDEA"],
  ["#3C6E71", "#F4E9D8", "#D9A441", "#1F2F3A", "#E27D60"],
  ["#8E5B4B", "#F2E2CE", "#E8B87A", "#2F3A40", "#9DB8A5"],
  ["#31546B", "#F2D49B", "#E7E1D3", "#C8654B", "#8BB0B8"],
  ["#B7A98A", "#2A3A33", "#F6F0DF", "#C0583F", "#5F8575"],
  ["#2E3B32", "#E3C27A", "#D5DCCB", "#C8704F", "#7FA38F"],
  ["#EBC6B0", "#33475B", "#C8553D", "#F8F1E4", "#5E9387"],
  ["#4C5D7A", "#F0CE9A", "#F1ECE0", "#D5705A", "#1C2638"],
  ["#9C6B52", "#F4E7D3", "#2B3A46", "#E5A55E", "#86A89B"],
]

/** xmur3 string hash: turns any string into a well mixed 32-bit seed. */
function hashSeed(text: string): () => number {
  let h = 1779033703 ^ text.length
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 3432918353)
    h = (h << 13) | (h >>> 19)
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507)
    h = Math.imul(h ^ (h >>> 13), 3266489909)
    return (h ^= h >>> 16) >>> 0
  }
}

/** mulberry32: a small PRNG with a 32-bit state. */
function prng(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const num = (n: number) => String(Math.round(n * 100) / 100 + 0)
type Pt = [number, number]
type Move = (x: number, y: number) => Pt

class PathBuilder {
  private parts: string[] = []
  private readonly at: Move
  private readonly sweep: 0 | 1
  constructor(at: Move, sweep: 0 | 1) { this.at = at; this.sweep = sweep }
  M(x: number, y: number) { const [px, py] = this.at(x, y); this.parts.push(`M${num(px)} ${num(py)}`); return this }
  L(x: number, y: number) { const [px, py] = this.at(x, y); this.parts.push(`L${num(px)} ${num(py)}`); return this }
  /** Arc of radius r to (x, y); `sweep` is given in the unflipped frame. */
  A(r: number, x: number, y: number, large: 0 | 1, sweep: 0 | 1) {
    const [px, py] = this.at(x, y)
    this.parts.push(`A${num(r)} ${num(r)} 0 ${large} ${this.sweep ? sweep : (1 - sweep) as 0 | 1} ${num(px)} ${num(py)}`)
    return this
  }
  Z() { this.parts.push("Z"); return this }
  get d() { return this.parts.join("") }
}

export function projectGlyph(seed: string): Glyph {
  const next = hashSeed(String(seed))
  const rnd = prng(next())
  const between = (a: number, b: number) => a + rnd() * (b - a)
  const pick = <T,>(list: readonly T[]) => list[Math.floor(rnd() * list.length)]!

  const palette = pick(GLYPH_PALETTES)
  const inks = palette.slice(1)
  for (let i = inks.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    ;[inks[i], inks[j]] = [inks[j]!, inks[i]!]
  }
  const [c0, c1, c2, c3] = inks as [string, string, string, string]
  const kind = Math.floor(rnd() * 8)
  const turns = Math.floor(rnd() * 4)
  const mirror = rnd() < 0.5

  // Every point goes through `at`: the composition is turned a quarter at a time and may be mirrored, so one family of layouts
  // gives eight looks.
  const at: Move = (x, y) => {
    let px = mirror ? 100 - x : x
    let py = y
    for (let i = 0; i < turns; i++) [px, py] = [100 - py, px]
    return [px, py]
  }
  const sweepFlip: 0 | 1 = mirror ? 0 : 1
  const path = () => new PathBuilder(at, sweepFlip)
  const shapes: GlyphShape[] = []
  const circle = (cx: number, cy: number, r: number, fill: string) => {
    const [px, py] = at(cx, cy)
    shapes.push({ kind: "circle", cx: +num(px), cy: +num(py), r: +num(r), fill })
  }
  const poly = (points: Pt[], fill: string) => {
    const p = path()
    points.forEach(([x, y], i) => (i ? p.L(x, y) : p.M(x, y)))
    shapes.push({ kind: "path", d: p.Z().d, fill })
  }
  const turn = (x: number, y: number, cx: number, cy: number, deg: number): Pt => {
    const a = (deg * Math.PI) / 180
    const dx = x - cx
    const dy = y - cy
    return [cx + dx * Math.cos(a) - dy * Math.sin(a), cy + dx * Math.sin(a) + dy * Math.cos(a)]
  }
  /** A rectangle with rounded corners, turned by `deg` around its centre. */
  const rect = (cx: number, cy: number, w: number, h: number, round: number, deg: number, fill: string) => {
    const rr = Math.min(round, w / 2, h / 2)
    const x0 = cx - w / 2
    const y0 = cy - h / 2
    const t = (x: number, y: number) => turn(x, y, cx, cy, deg)
    const p = path()
    const m = (x: number, y: number) => { const [a, b] = t(x, y); return [a, b] as Pt }
    const go = (kindOf: "M" | "L", x: number, y: number) => { const [a, b] = m(x, y); kindOf === "M" ? p.M(a, b) : p.L(a, b) }
    const arc = (x: number, y: number) => { const [a, b] = m(x, y); p.A(rr, a, b, 0, 1) }
    go("M", x0 + rr, y0); go("L", x0 + w - rr, y0)
    rr > 0 ? arc(x0 + w, y0 + rr) : go("L", x0 + w, y0)
    go("L", x0 + w, y0 + h - rr)
    rr > 0 ? arc(x0 + w - rr, y0 + h) : go("L", x0 + w, y0 + h)
    go("L", x0 + rr, y0 + h)
    rr > 0 ? arc(x0, y0 + h - rr) : go("L", x0, y0 + h)
    go("L", x0, y0 + rr)
    rr > 0 ? arc(x0 + rr, y0) : go("L", x0, y0)
    shapes.push({ kind: "path", d: p.Z().d, fill })
  }
  /** A pie slice: `sweepDeg` of a disc of radius r around (cx, cy), starting at angle `from`. */
  const slice = (cx: number, cy: number, r: number, from: number, sweepDeg: number, fill: string) => {
    const a0 = (from * Math.PI) / 180
    const a1 = ((from + sweepDeg) * Math.PI) / 180
    const p = path().M(cx, cy).L(cx + r * Math.cos(a0), cy + r * Math.sin(a0)).A(r, cx + r * Math.cos(a1), cy + r * Math.sin(a1), sweepDeg > 180 ? 1 : 0, 1).Z()
    shapes.push({ kind: "path", d: p.d, fill })
  }
  const dots = (x0: number, y0: number, cols: number, rows: number, gap: number, r: number, fill: string) => {
    const p = path()
    for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
      const x = x0 + col * gap
      const y = y0 + row * gap
      p.M(x - r, y).A(r, x + r, y, 0, 1).A(r, x - r, y, 0, 1).Z()
    }
    shapes.push({ kind: "path", d: p.d, fill })
  }

  switch (kind) {
    case 0: { // sun on a horizon
      const r = between(23, 30)
      const cx = between(38, 62)
      const cy = between(38, 50)
      circle(cx, cy, r, c0)
      rect(50, cy + between(4, 10) + 60, 140, 120, 0, 0, c1)
      circle(between(70, 84), between(14, 26), between(5, 8), c2)
      break
    }
    case 1: { // two circles and a leaning bar
      const x = between(30, 38)
      const y = between(42, 56)
      rect(between(44, 58), 50, between(12, 18), 130, between(0, 6), between(-34, 34), c2)
      circle(x, y, between(21, 27), c0)
      circle(x + between(24, 32), y + between(-12, 12), between(17, 24), c1)
      break
    }
    case 2: { // nested quarter discs from a corner
      slice(between(-4, 4), between(-4, 4), between(96, 106), 0, 90, c0)
      slice(0, 0, between(66, 76), 0, 90, c1)
      slice(0, 0, between(36, 46), 0, 90, c2)
      circle(between(72, 84), between(72, 84), between(6, 9), c3)
      break
    }
    case 3: { // three bands and a disc
      const deg = pick([-45, -30, 30, 45, -60, 60])
      const a = (deg * Math.PI) / 180
      const nx = -Math.sin(a)
      const ny = Math.cos(a)
      const gap = between(24, 30)
      ;[[-gap, c0], [0, c1], [gap, c2]].forEach(([offset, fill]) => {
        const o = (offset as number) + between(-3, 3)
        rect(50 + nx * o, 50 + ny * o, 170, between(13, 20), 0, deg, fill as string)
      })
      circle(between(30, 70), between(30, 70), between(11, 16), c3)
      break
    }
    case 4: { // facing half discs
      const cx = 50
      const cy = between(44, 56)
      const r = between(31, 38)
      slice(cx, cy, r, 0, 180, c0)
      slice(cx, cy, r * between(0.48, 0.6), 180, 180, c1)
      circle(between(18, 28), between(18, 28), between(5, 8), c2)
      rect(between(72, 82), between(70, 82), between(8, 11), between(26, 36), 4, between(-20, 20), c3)
      break
    }
    case 5: { // two triangles and a dot
      poly([[50, between(10, 18)], [between(84, 92), between(80, 88)], [between(8, 16), between(80, 88)]], c0)
      const cx = between(44, 56)
      const cy = between(54, 64)
      const s = between(13, 17)
      poly([[cx - s, cy - s * 0.7], [cx + s, cy - s * 0.7], [cx, cy + s]], c1)
      circle(between(76, 86), between(14, 24), between(5, 8), c2)
      break
    }
    case 6: { // a dot grid over a disc
      const cols = pick([3, 4])
      const gap = between(15, 18)
      dots(between(40, 50), between(14, 22), cols, cols, gap, between(3.4, 4.6), c1)
      circle(between(30, 44), between(54, 68), between(25, 33), c0)
      rect(between(66, 78), between(80, 90), between(22, 30), between(9, 12), 5, 0, c2)
      break
    }
    default: { // two turned tiles and a disc
      const size = between(46, 54)
      rect(between(34, 42), between(34, 42), size, size, between(12, 18), between(-14, 14), c0)
      rect(between(56, 66), between(56, 66), between(34, 44), between(34, 44), between(10, 16), between(-22, 22), c1)
      circle(between(24, 34), between(70, 80), between(9, 14), c2)
      break
    }
  }
  return { background: palette[0], layout: kind, shapes }
}

/** The tile as an SVG string: for tests, exports and anywhere a plain image is needed. */
export function projectGlyphSvg(seed: string, size = 64): string {
  const glyph = projectGlyph(seed)
  const body = glyph.shapes
    .map((s) => (s.kind === "circle" ? `<circle cx="${s.cx}" cy="${s.cy}" r="${s.r}" fill="${s.fill}"/>` : `<path d="${s.d}" fill="${s.fill}"/>`))
    .join("")
  const id = `g${Math.abs(hashSeed(seed)()).toString(36)}`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100"><clipPath id="${id}"><rect width="100" height="100" rx="${GLYPH_CORNER}"/></clipPath><g clip-path="url(#${id})"><rect width="100" height="100" fill="${glyph.background}"/>${body}</g></svg>`
}
