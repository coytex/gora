/** Helpers of the renderer for SVG: safe paths, path translation, gradients as SVG defs, a few generated shapes. */
import type { Paint } from "./model"
import { cssColor } from "./variables"

export const PATH_RE = /^[MmLlHhVvCcSsQqTtAaZz0-9eE.,\s+-]{1,200000}$/
export const safePath = (d: string): string | null => (PATH_RE.test(d) ? d : null)

export const px = (n: number): string => `${Math.round(n * 100) / 100}px`
export const num = (n: number): string => String(Math.round(n * 1000) / 1000)

export type Hex = (value: string | undefined) => string | null

interface P { x: number; y: number }
const handles = (p: Paint): [P, P, P] => {
  const h = p.gradientHandlePositions
  return h && h.length >= 3 ? [h[0]!, h[1]!, h[2]!] : [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }, { x: 0, y: 1 }]
}
const stopsOf = (p: Paint, hex: Hex): Array<{ t: number; color: string }> =>
  (p.gradientStops ?? []).flatMap((s) => { const c = hex(s.color); return c ? [{ t: s.position, color: cssColor(c, p.opacity ?? 1) }] : [] })

/** A linear gradient whose third handle is not perpendicular to its axis in pixels: the isolines are slanted, which CSS `linear-gradient` cannot draw. */
export function isSkewedLinear(p: Paint, w: number, h: number): boolean {
  if (p.type !== "GRADIENT_LINEAR" || !p.gradientHandlePositions || p.gradientHandlePositions.length < 3) return false
  const [h0, h1, h2] = handles(p)
  const ax = (h1.x - h0.x) * w, ay = (h1.y - h0.y) * h, bx = (h2.x - h0.x) * w, by = (h2.y - h0.y) * h
  const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by)
  return la > 1e-6 && lb > 1e-6 && Math.abs(ax * bx + ay * by) / (la * lb) > 0.01
}

/** A CSS gradient for a paint in a box `w` x `h`, or null (solid-only or no stops). Linear is exact, radial exact unless rotated, the rest approximate. */
export function gradientCss(p: Paint, w: number, h: number, hex: Hex): string | null {
  const stops = stopsOf(p, hex)
  if (stops.length === 0) return null
  const [h0, h1, h2] = handles(p)
  const P0 = { x: h0.x * w, y: h0.y * h }, P1 = { x: h1.x * w, y: h1.y * h }, P2 = { x: h2.x * w, y: h2.y * h }
  const list = (scale: number, unit: string) => stops.map((s) => `${s.color} ${num(s.t * scale)}${unit}`).join(",")
  if (p.type === "GRADIENT_LINEAR") {
    const dx = P1.x - P0.x, dy = P1.y - P0.y, len = Math.hypot(dx, dy)
    if (len < 1e-6) return `linear-gradient(${stops[0]!.color},${stops[0]!.color})`
    const ux = dx / len, uy = dy / len
    const theta = Math.atan2(ux, -uy)
    const L = Math.abs(w * Math.sin(theta)) + Math.abs(h * Math.cos(theta))
    const S = { x: w / 2 - (ux * L) / 2, y: h / 2 - (uy * L) / 2 }
    const base = ((P0.x - S.x) * ux + (P0.y - S.y) * uy) / L
    const f = len / L
    return `linear-gradient(${num((theta * 180) / Math.PI)}deg,${stops.map((s) => `${s.color} ${num((base + s.t * f) * 100)}%`).join(",")})`
  }
  if (p.type === "GRADIENT_ANGULAR") {
    const from = (Math.atan2(P1.x - P0.x, -(P1.y - P0.y)) * 180) / Math.PI
    return `conic-gradient(from ${num(from)}deg at ${num(P0.x)}px ${num(P0.y)}px,${list(360, "deg")})`
  }
  const rx = Math.max(0.01, Math.hypot(P1.x - P0.x, P1.y - P0.y)), ry = Math.max(0.01, Math.hypot(P2.x - P0.x, P2.y - P0.y))
  return `radial-gradient(ellipse ${num(rx)}px ${num(ry)}px at ${num(P0.x)}px ${num(P0.y)}px,${list(100, "%")})`
}

/** The solid colour of a paint as a CSS colour, or null. */
export function solidCss(p: Paint, hex: Hex): string | null {
  const c = p.type === "SOLID" ? hex(p.color) : null
  return c ? cssColor(c, p.opacity ?? 1) : null
}

export interface SvgDef { tag: "linearGradient" | "radialGradient"; attrs: Record<string, string>; stops: Array<{ offset: string; color: string }> }
/** A paint as an SVG `fill` value; gradients push their `<defs>` entry (exact: the handles become the gradient's own transform). */
export function svgFill(p: Paint, id: string, w: number, h: number, hex: Hex, defs: SvgDef[]): string {
  if (p.type === "SOLID") { const c = solidCss(p, hex); return c ?? "none" }
  const stops = stopsOf(p, hex)
  if (stops.length === 0) return "none"
  const [h0, h1, h2] = handles(p)
  const P0 = { x: h0.x * w, y: h0.y * h }, P1 = { x: h1.x * w, y: h1.y * h }, P2 = { x: h2.x * w, y: h2.y * h }
  const st = stops.map((s) => ({ offset: num(s.t), color: s.color }))
  if (p.type === "GRADIENT_LINEAR") {
    // the unit vector (0,0)-(1,0) through the handles' own transform: the isolines run parallel to P2 - P0, as in Figma
    const det = (P1.x - P0.x) * (P2.y - P0.y) - (P1.y - P0.y) * (P2.x - P0.x)
    if (Math.abs(det) < 1e-9) defs.push({ tag: "linearGradient", attrs: { id, gradientUnits: "userSpaceOnUse", x1: num(P0.x), y1: num(P0.y), x2: num(P1.x), y2: num(P1.y) }, stops: st })
    else defs.push({ tag: "linearGradient", attrs: { id, gradientUnits: "userSpaceOnUse", x1: "0", y1: "0", x2: "1", y2: "0", gradientTransform: `matrix(${num(P1.x - P0.x)} ${num(P1.y - P0.y)} ${num(P2.x - P0.x)} ${num(P2.y - P0.y)} ${num(P0.x)} ${num(P0.y)})` }, stops: st })
    return `url(#${id})`
  }
  if (p.type === "GRADIENT_RADIAL" || p.type === "GRADIENT_DIAMOND" || p.type === "GRADIENT_ANGULAR") {
    defs.push({ tag: "radialGradient", attrs: { id, gradientUnits: "userSpaceOnUse", cx: "0", cy: "0", r: "1", gradientTransform: `matrix(${num(P1.x - P0.x)} ${num(P1.y - P0.y)} ${num(P2.x - P0.x)} ${num(P2.y - P0.y)} ${num(P0.x)} ${num(P0.y)})` }, stops: st })
    return `url(#${id})`
  }
  return "none"
}

// ---- path translation (absolute commands move, relative ones stay; used to put a mask shape in its parent's space) ----
const ARGS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 }
export function translatePath(d: string, dx: number, dy: number): string | null {
  if (!PATH_RE.test(d)) return null
  const out: string[] = []
  const re = /([MmLlHhVvCcSsQqTtAaZz])([^MmLlHhVvCcSsQqTtAaZz]*)/g
  let m: RegExpExecArray | null
  let first = true
  while ((m = re.exec(d))) {
    const cmd = m[1]!
    const nums = (m[2]!.match(/-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g) ?? []).map(Number)
    const up = cmd.toUpperCase()
    const n = ARGS[up]!
    if (cmd === "Z" || cmd === "z") { out.push("Z"); continue }
    const abs = cmd === up
    for (let i = 0; i + n <= nums.length || (n === 0 && i === 0); i += n) {
      const a = nums.slice(i, i + n)
      if (abs || (first && up === "M")) {
        if (up === "H") a[0] = a[0]! + dx
        else if (up === "V") a[0] = a[0]! + dy
        else if (up === "A") { a[5] = a[5]! + dx; a[6] = a[6]! + dy }
        else for (let k = 0; k < a.length; k += 2) { a[k] = a[k]! + dx; a[k + 1] = a[k + 1]! + dy }
      }
      const c = up === "M" ? (first ? "M" : cmd === "M" ? "L" : "l") : cmd
      out.push(`${c}${a.map(num).join(" ")}`)
      first = false
      if (n === 0) break
    }
  }
  return out.join(" ")
}

/** The outline of a regular polygon or a star in a `w` x `h` box (when the file carries no geometry). */
export function polygonPath(w: number, h: number, points: number, innerRatio: number | null): string {
  const n = Math.max(3, Math.min(60, Math.round(points)))
  const cx = w / 2, cy = h / 2, rx = w / 2, ry = h / 2
  const pts: string[] = []
  const steps = innerRatio === null ? n : n * 2
  for (let i = 0; i < steps; i++) {
    const r = innerRatio === null || i % 2 === 0 ? 1 : innerRatio
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / steps
    pts.push(`${i === 0 ? "M" : "L"}${num(cx + Math.cos(a) * rx * r)} ${num(cy + Math.sin(a) * ry * r)}`)
  }
  return `${pts.join(" ")} Z`
}

/** An ellipse arc (a pie or a ring) as a path; angles in radians from 3 o'clock, clockwise. */
export function arcPath(w: number, h: number, start: number, end: number, inner: number): string {
  const cx = w / 2, cy = h / 2, rx = w / 2, ry = h / 2
  const pt = (a: number, k: number) => `${num(cx + Math.cos(a) * rx * k)} ${num(cy + Math.sin(a) * ry * k)}`
  const sweep = end - start
  if (Math.abs(sweep) >= Math.PI * 2 - 1e-3) {
    const outer = `M${num(cx - rx)} ${num(cy)} A${num(rx)} ${num(ry)} 0 1 1 ${num(cx + rx)} ${num(cy)} A${num(rx)} ${num(ry)} 0 1 1 ${num(cx - rx)} ${num(cy)} Z`
    return inner > 0 ? `${outer} M${num(cx - rx * inner)} ${num(cy)} A${num(rx * inner)} ${num(ry * inner)} 0 1 0 ${num(cx + rx * inner)} ${num(cy)} A${num(rx * inner)} ${num(ry * inner)} 0 1 0 ${num(cx - rx * inner)} ${num(cy)} Z` : outer
  }
  const large = Math.abs(sweep) > Math.PI ? 1 : 0
  const dir = sweep >= 0 ? 1 : 0
  let d = `M${pt(start, 1)} A${num(rx)} ${num(ry)} 0 ${large} ${dir} ${pt(end, 1)}`
  d += inner > 0 ? ` L${pt(end, inner)} A${num(rx * inner)} ${num(ry * inner)} 0 ${large} ${dir ? 0 : 1} ${pt(start, inner)} Z` : ` L${num(cx)} ${num(cy)} Z`
  return d
}
