import { describe, expect, it } from "vitest"
import {
  canAnimate, contourLevels, contourSegments, createNoise, dotPositions, fieldAt, frameDue, RIPPLE_SECONDS, sampleGrid, type FieldState,
} from "./chat-backdrop-field"

const calm: FieldState = { drift: 0, lens: null, ripples: [] }

describe("chat backdrop field", () => {
  it("the same seed draws the same relief, another seed another one", () => {
    const a = createNoise(7), b = createNoise(7), c = createNoise(8)
    const points = [[0.3, 0.7], [12.5, 3.25], [200.1, 99.9]]
    for (const [x, y] of points) expect(a(x!, y!)).toBe(b(x!, y!))
    expect(points.some(([x, y]) => a(x!, y!) !== c(x!, y!))).toBe(true)
    for (const [x, y] of points) expect(Math.abs(a(x!, y!))).toBeLessThanOrEqual(1)
  })

  it("contours a slope into straight segments at each level it crosses", () => {
    // A ramp rising to the right: level 0.5 crosses every row once, at x = 50
    const grid = sampleGrid(100, 40, 10, (x) => x / 100)
    const segments = contourSegments(grid, [0.5])
    expect(segments.length).toBeGreaterThan(0)
    for (let i = 0; i < segments.length; i += 4) {
      expect(segments[i]).toBeCloseTo(50, 5)
      expect(segments[i + 2]).toBeCloseTo(50, 5)
    }
    // Levels outside the field's range draw nothing
    expect(contourSegments(grid, [5]).length).toBe(0)
  })

  it("the lens bends the relief only near the cursor, the ripple travels outward and fades", () => {
    const noise = createNoise(7)
    const lens: FieldState = { ...calm, lens: { x: 100, y: 100, strength: 1 } }
    expect(fieldAt(noise, 100, 100, lens) - fieldAt(noise, 100, 100, calm)).toBeGreaterThan(0.25)
    expect(Math.abs(fieldAt(noise, 600, 600, lens) - fieldAt(noise, 600, 600, calm))).toBeLessThan(1e-6)
    const early: FieldState = { ...calm, ripples: [{ x: 0, y: 0, age: 0.2 }] }
    const late: FieldState = { ...calm, ripples: [{ x: 0, y: 0, age: 0.2 + RIPPLE_SECONDS }] }
    const ring = 0.2 * 520
    expect(fieldAt(noise, ring, 0, early) - fieldAt(noise, ring, 0, calm)).toBeGreaterThan(0.15)
    expect(fieldAt(noise, ring, 0, late)).toBe(fieldAt(noise, ring, 0, calm))
  })

  it("dots move away from the cursor and stay put without it", () => {
    const still = dotPositions(220, 220, 22, calm)
    const pushed = dotPositions(220, 220, 22, { ...calm, lens: { x: 110, y: 110, strength: 1 } })
    expect(still.length).toBe(pushed.length)
    expect(still.length).toBe(10 * 10 * 2)
    expect(Array.from(pushed).some((v, i) => Math.abs(v - still[i]!) > 1)).toBe(true)
  })

  it("levels are even and symmetric", () => {
    const levels = contourLevels(0.5, 1)
    expect(levels).toEqual([-1, -0.5, 0, 0.5, 1])
  })

  it("never animates faster than ~30 fps, nor when hidden, off-screen, reduced or on battery", () => {
    expect(frameDue(1000, 990)).toBe(false)
    expect(frameDue(1033, 1000)).toBe(true)
    const on = { visible: true, onScreen: true, reducedMotion: false, onBattery: false }
    expect(canAnimate(on)).toBe(true)
    expect(canAnimate({ ...on, visible: false })).toBe(false)
    expect(canAnimate({ ...on, onScreen: false })).toBe(false)
    expect(canAnimate({ ...on, reducedMotion: true })).toBe(false)
    expect(canAnimate({ ...on, onBattery: true })).toBe(false)
  })
})
