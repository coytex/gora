/**
 * The linear part of a node's own transform: `rotation` (degrees, counter-clockwise, about the node's top-left) and an optional `flip`
 * of its own axes (Figma stores a flip as a negative determinant). Matrices are `[a, b, c, d]` with x' = a x + c y, y' = b x + d y
 * (the CSS `matrix(a, b, c, d, 0, 0)` and Figma's relativeTransform without the translation). Pure, shared by the renderer, the importer
 * and the editor's pointer maths.
 */
export type Lin = readonly [number, number, number, number]
export type Flip = "X" | "Y"
export const IDENTITY: Lin = [1, 0, 0, 1]

/** `R(rotation) * F(flip)`: the flip is applied first (in the node's own axes), then the turn. */
export function linOf(n: { rotation?: number; flip?: Flip | undefined }): Lin {
  const rot = n.rotation ?? 0
  if (!rot && !n.flip) return IDENTITY
  const t = (-rot * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t)
  const fx = n.flip === "X" ? -1 : 1, fy = n.flip === "Y" ? -1 : 1
  return [c * fx, s * fx, -s * fy, c * fy]
}
export const mulLin = (p: Lin, q: Lin): Lin => [p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1], p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3]]
export function invLin(m: Lin): Lin {
  const det = m[0] * m[3] - m[1] * m[2]
  if (Math.abs(det) < 1e-12) return IDENTITY
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det]
}
export const applyLin = (m: Lin, v: { x: number; y: number }): { x: number; y: number } => ({ x: m[0] * v.x + m[2] * v.y, y: m[1] * v.x + m[3] * v.y })
export const isIdentity = (m: Lin): boolean => Math.abs(m[0] - 1) < 1e-9 && Math.abs(m[1]) < 1e-9 && Math.abs(m[2]) < 1e-9 && Math.abs(m[3] - 1) < 1e-9

/**
 * Splits a Figma 2x3 transform into the node's x/y (its translation), `rotation` (degrees, counter-clockwise) and `flip`. A negative
 * determinant is a reflection: an axis-aligned one becomes a plain flip of X (a < 0) or Y (d < 0); a turned one is a flip of Y after a turn.
 */
export function decomposeTransform(t: number[][]): { x: number; y: number; rotation: number; flip?: Flip } {
  const a = t[0]![0]!, c = t[0]![1]!, b = t[1]![0]!, d = t[1]![1]!
  const x = t[0]![2]!, y = t[1]![2]!
  const det = a * d - b * c
  if (det < 0) {
    if (Math.abs(b) < 1e-9 && Math.abs(c) < 1e-9) return a < 0 ? { x, y, rotation: 0, flip: "X" } : { x, y, rotation: 0, flip: "Y" }
    return { x, y, rotation: (Math.atan2(-b, a) * 180) / Math.PI, flip: "Y" }
  }
  return { x, y, rotation: (Math.atan2(-b, a) * 180) / Math.PI }
}

/** The 2x3 transform as the 6 numbers of a CSS/SVG `matrix()`. */
export const toMatrix6 = (m: Lin, tx: number, ty: number): [number, number, number, number, number, number] => [m[0], m[1], m[2], m[3], tx, ty]

/** Parses a Figma `relativeTransform`: 2 rows of 3 finite numbers, or undefined. */
export function parseTransform(t: unknown): number[][] | undefined {
  if (!Array.isArray(t) || t.length !== 2) return undefined
  for (const row of t) if (!Array.isArray(row) || row.length !== 3 || row.some((v) => typeof v !== "number" || !Number.isFinite(v))) return undefined
  return t as number[][]
}

/** 2x3 affine maps `[[a, c, tx], [b, d, ty]]` (Figma's relativeTransform): product `p * q` (q first) and inverse. */
export function affineMul(p: number[][], q: number[][]): number[][] {
  const [a1, c1, e1] = p[0]!, [b1, d1, f1] = p[1]!, [a2, c2, e2] = q[0]!, [b2, d2, f2] = q[1]!
  return [[a1! * a2! + c1! * b2!, a1! * c2! + c1! * d2!, a1! * e2! + c1! * f2! + e1!], [b1! * a2! + d1! * b2!, b1! * c2! + d1! * d2!, b1! * e2! + d1! * f2! + f1!]]
}
export function affineInv(t: number[][]): number[][] {
  const [a, c, e] = t[0]!, [b, d, f] = t[1]!
  const det = a! * d! - b! * c!
  if (Math.abs(det) < 1e-12) return [[1, 0, 0], [0, 1, 0]]
  const ia = d! / det, ic = -c! / det, ib = -b! / det, id = a! / det
  return [[ia, ic, -(ia * e! + ic * f!)], [ib, id, -(ib * e! + id * f!)]]
}
