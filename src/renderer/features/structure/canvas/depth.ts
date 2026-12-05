/**
 * Depth of the map: every displayed node sits on one of a few flat planes by its architectural role, the planes shift
 * against each other with the pointer (parallax) and carry softer, larger shadows the nearer they are. Pure: the plane
 * assignment and the offset math live here; the canvas applies them as CSS variables and rewritten edge paths.
 */
import type { Pt } from "./layout"

/** Back to front. The floor is the still reference: open service containers and open group frames. */
export type MapPlane = "floor" | "outside" | "data" | "api" | "client"
export const PLANE_ORDER: readonly MapPlane[] = ["floor", "outside", "data", "api", "client"]

/** How far a plane travels at full pointer deflection, in screen px. */
export const PLANE_SHIFT: Record<MapPlane, number> = { floor: 0, outside: 2, data: 5, api: 9, client: 12 }
/** A picked card comes this much closer than its plane. */
export const LIFT_SHIFT = 2

export const planeRank = (plane: MapPlane): number => PLANE_ORDER.indexOf(plane)

export const shiftOf = (plane: MapPlane, lifted = false): number => PLANE_SHIFT[plane] + (lifted && plane !== "floor" ? LIFT_SHIFT : 0)

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export interface ParallaxState {
  /** The «Объём» toggle. */
  enabled: boolean
  reducedMotion: boolean
  /** 0..1, lowered for crowded maps. */
  strength?: number
  /** Viewport scale: the result is in canvas units, so that the travel stays the same on screen at any zoom. */
  zoom?: number
}

/**
 * Offset of a plane for a pointer position normalised to -1..1 from the middle of the map. Planes move against the
 * pointer, the nearer the further; the pointer is clamped, so the travel never exceeds the plane's shift.
 */
export function parallaxOffset(pointer: Pt, shift: number, state: ParallaxState): Pt {
  if (!state.enabled || state.reducedMotion) return { x: 0, y: 0 }
  const k = (-shift * clamp(state.strength ?? 1, 0, 1)) / Math.max(state.zoom ?? 1, 0.1)
  // `+ 0` turns a negative zero into a plain one
  return { x: clamp(pointer.x, -1, 1) * k + 0, y: clamp(pointer.y, -1, 1) * k + 0 }
}

/** One step of the easing toward the target: exponential, frame-rate independent. */
export function easeToward(current: Pt, target: Pt, dtMs: number, tauMs = 110): Pt {
  const k = 1 - Math.exp(-Math.max(0, dtMs) / tauMs)
  return { x: current.x + (target.x - current.x) * k, y: current.y + (target.y - current.y) * k }
}

/**
 * An edge between two planes: its first point moves with the source plane, its last with the target plane, the points
 * between by their share of the length. `unit` is the offset of a plane whose shift is 1.
 */
export function shiftPolyline(points: readonly Pt[], fromShift: number, toShift: number, unit: Pt): Pt[] {
  let total = 0
  const at: number[] = points.map((p, i) => {
    if (i > 0) total += Math.hypot(p.x - points[i - 1]!.x, p.y - points[i - 1]!.y)
    return total
  })
  return points.map((p, i) => {
    const t = total > 0 ? at[i]! / total : points.length > 1 ? i / (points.length - 1) : 0
    const shift = fromShift + (toShift - fromShift) * t
    return { x: p.x + unit.x * shift, y: p.y + unit.y * shift }
  })
}

/** How much motion a map of this many displayed nodes gets: full, half-rate and weaker, or none (planes and shadows stay). */
export type MotionTier = "full" | "lite" | "still"
export const MOTION_FULL_MAX = 120
export const MOTION_LITE_MAX = 260
export const TIER_STRENGTH: Record<MotionTier, number> = { full: 1, lite: 0.6, still: 0 }
export const motionTier = (count: number): MotionTier => (count <= MOTION_FULL_MAX ? "full" : count <= MOTION_LITE_MAX ? "lite" : "still")
/** Frames that keep taking longer than this drop the map one tier. */
export const SLOW_FRAME_MS = 28
export function degradeTier(tier: MotionTier, averageFrameMs: number): MotionTier {
  if (averageFrameMs <= SLOW_FRAME_MS) return tier
  return tier === "full" ? "lite" : "still"
}

const PREF_KEY = "structure:mapDepth"
/** The toggle is remembered per device; on unless it was switched off. */
export function readDepthPref(): boolean {
  try { return localStorage.getItem(PREF_KEY) !== "0" } catch { return true }
}
export function writeDepthPref(on: boolean): void {
  try { localStorage.setItem(PREF_KEY, on ? "1" : "0") } catch { /* per-device convenience */ }
}
