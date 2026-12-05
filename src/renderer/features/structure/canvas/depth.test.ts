import { describe, expect, it } from "vitest"
import {
  degradeTier,
  easeToward,
  LIFT_SHIFT,
  motionTier,
  parallaxOffset,
  PLANE_ORDER,
  PLANE_SHIFT,
  planeRank,
  shiftOf,
  shiftPolyline,
} from "./depth"


describe("planes", () => {
  it("nearer planes travel further; the floor stays put and the nearest stays subtle", () => {
    const shifts = PLANE_ORDER.map((p) => PLANE_SHIFT[p])
    expect(shifts[0]).toBe(0)
    expect([...shifts].sort((a, b) => a - b)).toEqual(shifts)
    expect(new Set(shifts).size).toBe(shifts.length)
    expect(shifts[shifts.length - 1]).toBeGreaterThanOrEqual(6)
    expect(shiftOf("client", true)).toBeLessThanOrEqual(14)
    expect(shiftOf("api", true)).toBe(PLANE_SHIFT.api + LIFT_SHIFT)
    expect(shiftOf("floor", true)).toBe(0)
    expect(planeRank("client")).toBeGreaterThan(planeRank("api"))
  })
})

describe("parallax offset", () => {
  const on = { enabled: true, reducedMotion: false }

  it("is depth times pointer, against the pointer", () => {
    expect(parallaxOffset({ x: 1, y: -0.5 }, 12, on)).toEqual({ x: -12, y: 6 })
    expect(parallaxOffset({ x: 0.5, y: 0.5 }, 5, on)).toEqual({ x: -2.5, y: -2.5 })
    expect(parallaxOffset({ x: 0, y: 0 }, 12, on)).toEqual({ x: 0, y: 0 })
    expect(parallaxOffset({ x: 1, y: 1 }, 0, on)).toEqual({ x: 0, y: 0 })
  })

  it("is clamped to the plane's shift however far the pointer goes", () => {
    expect(parallaxOffset({ x: 7, y: -30 }, 9, on)).toEqual({ x: -9, y: 9 })
  })

  it("is zero with reduced motion or the toggle off", () => {
    expect(parallaxOffset({ x: 1, y: 1 }, 12, { enabled: true, reducedMotion: true })).toEqual({ x: 0, y: 0 })
    expect(parallaxOffset({ x: 1, y: 1 }, 12, { enabled: false, reducedMotion: false })).toEqual({ x: 0, y: 0 })
  })

  it("keeps its size on screen at any zoom and weakens with the strength", () => {
    expect(parallaxOffset({ x: 1, y: 0 }, 12, { ...on, zoom: 0.5 })).toEqual({ x: -24, y: 0 })
    expect(parallaxOffset({ x: 1, y: 0 }, 12, { ...on, zoom: 2 })).toEqual({ x: -6, y: 0 })
    expect(parallaxOffset({ x: 1, y: 0 }, 10, { ...on, strength: 0.6 })).toEqual({ x: -6, y: 0 })
    expect(parallaxOffset({ x: 1, y: 0 }, 10, { ...on, strength: 0 })).toEqual({ x: 0, y: 0 })
  })

  it("eases toward the target and never overshoots", () => {
    const step = easeToward({ x: 0, y: 0 }, { x: 1, y: -1 }, 16)
    expect(step.x).toBeGreaterThan(0)
    expect(step.x).toBeLessThan(1)
    expect(step.y).toBeCloseTo(-step.x)
    expect(easeToward({ x: 0, y: 0 }, { x: 1, y: 1 }, 10_000).x).toBeCloseTo(1)
    expect(easeToward({ x: 0.3, y: 0.3 }, { x: 1, y: 1 }, 0)).toEqual({ x: 0.3, y: 0.3 })
  })

  it("crowded maps get less motion, slow frames drop a tier", () => {
    expect(motionTier(40)).toBe("full")
    expect(motionTier(200)).toBe("lite")
    expect(motionTier(300)).toBe("still")
    expect(degradeTier("full", 16)).toBe("full")
    expect(degradeTier("full", 40)).toBe("lite")
    expect(degradeTier("lite", 40)).toBe("still")
  })
})

describe("edges between planes", () => {
  const unitOffset = parallaxOffset({ x: 1, y: 1 }, 1, { enabled: true, reducedMotion: false })

  it("each end follows the offset of its own plane", () => {
    const points = [{ x: 0, y: 0 }, { x: 100, y: 0 }]
    const moved = shiftPolyline(points, PLANE_SHIFT.client, PLANE_SHIFT.data, unitOffset)
    expect(moved[0]).toEqual(parallaxOffset({ x: 1, y: 1 }, PLANE_SHIFT.client, { enabled: true, reducedMotion: false }))
    const end = parallaxOffset({ x: 1, y: 1 }, PLANE_SHIFT.data, { enabled: true, reducedMotion: false })
    expect(moved[1]).toEqual({ x: 100 + end.x, y: end.y })
  })

  it("bend points move by their share of the length", () => {
    const moved = shiftPolyline([{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 10 }, { x: 40, y: 10 }], 10, 0, { x: 1, y: 0 })
    expect(moved.map((p) => p.x)).toEqual([10, 30 + 4, 30 + 2, 40])
    expect(moved.map((p) => p.y)).toEqual([0, 0, 10, 10])
  })

  it("an edge inside one plane moves as a whole; at rest nothing moves", () => {
    const points = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 20 }]
    expect(shiftPolyline(points, 9, 9, { x: -1, y: 0.5 })).toEqual(points.map((p) => ({ x: p.x - 9, y: p.y + 4.5 })))
    expect(shiftPolyline(points, 12, 5, { x: 0, y: 0 })).toEqual(points)
    expect(shiftPolyline([{ x: 3, y: 3 }], 12, 5, { x: 1, y: 1 })).toEqual([{ x: 15, y: 15 }])
  })
})
