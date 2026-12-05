import { describe, expect, it } from "vitest"
import {
  BINARY_PRESETS, COLUMN_INSIDE, columnFactor, contrastOver, createBinaryField, glyphAlpha, glyphBudget, STREAMING_SPEED, SWIRL_SECONDS, vortexVelocity, wanderingVortices, type BinaryInputs,
} from "./chat-backdrop-binary"
import { BINARY_BASE_ALPHA, BINARY_BOOST_ALPHA, MAX_DIGITS } from "./chat-backdrop-binary-view"

const still: BinaryInputs = { time: 0, cursor: null, swirls: [], speed: 1 }

describe("«Двоичный код» flow", () => {
  it("gives a box one digit per 20 px cell, thins out on large windows and never passes the cap", () => {
    expect(glyphBudget(800, 600, 6000)).toBe(1200)
    const big = glyphBudget(2560, 1440, 100_000)
    expect(big).toBeLessThan((2560 * 1440) / 400)
    expect(glyphBudget(2560, 1440, 1600)).toBe(1600)
    expect(glyphBudget(0, 600, 6000)).toBe(0)
  })

  it("a vortex turns around its centre (sign = direction) and fades out far away", () => {
    const v = { x: 0, y: 0, strength: 5000, core: 60, reach: 300 }
    const [u, w] = vortexVelocity(v, 80, 0)
    expect(u).toBeCloseTo(0, 6)
    expect(w).toBeGreaterThan(10)
    const [, back] = vortexVelocity({ ...v, strength: -5000 }, 80, 0)
    expect(back).toBeLessThan(-10)
    expect(Math.hypot(...vortexVelocity(v, 2000, 0))).toBeLessThan(1e-6)
  })

  it("keeps 2–4 vortices wandering inside the box", () => {
    for (const t of [0, 100, 1000]) {
      const list = wanderingVortices(1000, 700, t)
      expect(list.length).toBeGreaterThanOrEqual(2)
      expect(list.length).toBeLessThanOrEqual(4)
      for (const v of list) { expect(v.x).toBeGreaterThan(0); expect(v.x).toBeLessThan(1000); expect(v.y).toBeGreaterThan(0); expect(v.y).toBeLessThan(700) }
    }
  })

  it("moves the digits along the flow, keeps them in the box, flips some 0↔1, and is the same for the same seed", () => {
    const a = createBinaryField(7, 600, 400, 300), b = createBinaryField(7, 600, 400, 300)
    expect(Array.from(a.x)).toEqual(Array.from(b.x))
    const startX = Float32Array.from(a.x), startGlyph = Uint8Array.from(a.glyph)
    for (let t = 0; t < 120; t += 1) a.step(1 / 30, { ...still, time: t / 30 })
    let moved = 0, flipped = 0
    for (let i = 0; i < a.count; i += 1) {
      if (Math.abs(a.x[i]! - startX[i]!) > 0.5) moved += 1
      if (a.glyph[i] !== startGlyph[i]) flipped += 1
      expect(a.x[i]).toBeGreaterThanOrEqual(-24); expect(a.x[i]).toBeLessThanOrEqual(624)
      expect(a.y[i]).toBeGreaterThanOrEqual(-24); expect(a.y[i]).toBeLessThanOrEqual(424)
      expect([0, 1]).toContain(a.glyph[i])
    }
    expect(moved).toBeGreaterThan(a.count * 0.8)
    expect(flipped).toBeGreaterThan(0)
    expect(flipped).toBeLessThan(a.count)
  })

  it("the flow quickens while the agent answers", () => {
    const f = createBinaryField(7, 600, 400, 10)
    const [u1, v1] = f.velocity(300, 200, still)
    const [u2, v2] = f.velocity(300, 200, { ...still, speed: STREAMING_SPEED })
    expect(Math.hypot(u2, v2)).toBeCloseTo(Math.hypot(u1, v1) * STREAMING_SPEED, 5)
  })

  it("the cursor adds a local vortex, a sent message a swirl from the composer that fades", () => {
    const f = createBinaryField(7, 800, 600, 10)
    const near = (inputs: BinaryInputs) => f.velocity(400 + 40, 300, inputs)
    const [, base] = near(still)
    const [, withCursor] = near({ ...still, cursor: { x: 400, y: 300, strength: 1 } })
    expect(withCursor - base).toBeGreaterThan(20)
    const [, far] = f.velocity(40, 40, { ...still, cursor: { x: 400, y: 300, strength: 1 } })
    expect(Math.abs(far - f.velocity(40, 40, still)[1])).toBeLessThan(0.5)
    const composer = { x: 400, y: 620 }
    const at = (age: number) => Math.hypot(...f.velocity(470, 600, { ...still, swirls: [{ ...composer, age }] }))
    const calm = Math.hypot(...f.velocity(470, 600, still))
    expect(at(0.2)).toBeGreaterThan(calm + 10)
    expect(at(SWIRL_SECONDS + 0.1)).toBeCloseTo(calm, 5)
  })

  it("fast currents glow a little brighter; digits fade in and out instead of popping", () => {
    expect(glyphAlpha(200, 5, 10, 0.05, 0.075)).toBeCloseTo(0.125, 5)
    expect(glyphAlpha(0, 5, 10, 0.05, 0.075)).toBeCloseTo(0.05, 5)
    expect(glyphAlpha(200, 0, 10, 0.05, 0.075)).toBe(0)
    expect(glyphAlpha(200, 10, 10, 0.05, 0.075)).toBe(0)
  })

  it("dims under the message column, full strength beside it", () => {
    const column = { left: 200, right: 800 }
    expect(columnFactor(500, column)).toBeCloseTo(COLUMN_INSIDE)
    expect(columnFactor(50, column)).toBe(1)
    expect(columnFactor(176, column)).toBeGreaterThan(COLUMN_INSIDE)
    expect(columnFactor(176, column)).toBeLessThan(1)
    expect(columnFactor(500, null)).toBe(1)
  })

  it("message text keeps its contrast: even on a digit's own pixels muted text stays above WCAG AA in both themes", () => {
    const worst = (BINARY_BASE_ALPHA + BINARY_BOOST_ALPHA) * COLUMN_INSIDE // brightest digit under the column
    const themes = [
      { bg: [250, 250, 250], ink: [10, 10, 10], text: [10, 10, 10], muted: [113, 113, 122] },
      { bg: [32, 34, 38], ink: [230, 231, 235], text: [230, 231, 235], muted: [154, 156, 163] },
    ]
    for (const t of themes) {
      const plain = contrastOver(t.muted, t.bg, t.ink, 0)
      const over = contrastOver(t.muted, t.bg, t.ink, worst)
      expect(over).toBeGreaterThan(4.5)
      expect(plain - over).toBeLessThan(0.2)
      expect(contrastOver(t.text, t.bg, t.ink, worst)).toBeGreaterThan(12)
    }
  })

  it("never puts more than MAX_DIGITS on screen, however large the window", () => {
    expect(glyphBudget(5120, 2880, Math.min(6000, MAX_DIGITS))).toBe(MAX_DIGITS)
  })

  it("«Тихо» is a calm texture: 40 % of the old opacity, neutral, half the digits, 3× slower", () => {
    const quiet = BINARY_PRESETS.quiet, bright = BINARY_PRESETS.bright, normal = BINARY_PRESETS.normal
    expect(quiet.baseAlpha).toBeCloseTo(bright.baseAlpha * 0.4, 5)
    expect(quiet.boostAlpha).toBeLessThan(bright.boostAlpha * 0.2)
    expect(quiet.accentShare).toBe(0)
    expect(quiet.columnInside).toBe(1)
    expect(glyphBudget(1000, 800, 10_000, quiet.spacing) / glyphBudget(1000, 800, 10_000, bright.spacing)).toBeCloseTo(0.5, 1)
    expect(quiet.glyphScale).toBeLessThan(1)
    expect(quiet.flow).toBeCloseTo(1 / 3, 5)
    // About 1 digit in 20 flips a minute: a mean of 20 minutes between flips
    expect((quiet.flipMin + quiet.flipSpread / 2) / 60).toBeCloseTo(20, 0)
    expect(quiet.swirl).toBe(0)
    expect(quiet.streaming).toBe(1)
    expect(quiet.cursorStrength).toBeLessThan(bright.cursorStrength / 2)
    expect(quiet.cursorReach).toBeLessThan(bright.cursorReach)
    expect(quiet.cursorEase).toBeLessThan(bright.cursorEase / 2)
    // «Обычно» lies between
    for (const key of ["baseAlpha", "boostAlpha", "accentShare", "spacing", "flow", "cursorStrength"] as const) {
      const [a, b] = [quiet[key], bright[key]].sort((x, y) => x - y)
      expect(normal[key]).toBeGreaterThanOrEqual(a!)
      expect(normal[key]).toBeLessThanOrEqual(b!)
    }
    // The lowest level moves slowly (6-10 fps); «Обычно» draws no more often than «Ярко»
    expect(quiet.frameMs).toBeGreaterThanOrEqual(100)
    expect(quiet.frameMs).toBeLessThanOrEqual(167)
    expect(quiet.frameMs!).toBeGreaterThan(normal.frameMs!)
    expect(normal.frameMs).toBeGreaterThanOrEqual(bright.frameMs!)
  })

  it("«Тихо» flips rarely (about 1 digit in 20 a minute) and ignores a sent message", () => {
    const quiet = BINARY_PRESETS.quiet
    const f = createBinaryField(7, 600, 400, 400, quiet)
    const withSwirl = { ...still, swirls: [{ x: 300, y: 420, age: 0.2 }] }
    expect(Math.hypot(...f.velocity(330, 400, withSwirl))).toBeCloseTo(Math.hypot(...f.velocity(330, 400, still)), 6)
    for (let t = 0; t < 600; t += 1) f.step(0.1, { ...still, time: t / 30, speed: quiet.flow })
    // About 1 in 20 a minute: 400 digits → ~20 flips
    expect(f.flips / f.count).toBeGreaterThan(0.01)
    expect(f.flips / f.count).toBeLessThan(0.12)
  })

  it("no level hides the pattern under the message column: quiet and normal are uniform, bright keeps half with a soft edge", () => {
    expect(BINARY_PRESETS.quiet.columnInside).toBe(1)
    expect(BINARY_PRESETS.normal.columnInside).toBe(1)
    expect(BINARY_PRESETS.bright.columnInside).toBe(0.5)
    const col = { left: 200, right: 800 }
    const inside = BINARY_PRESETS.bright.columnInside
    expect(columnFactor(500, col, inside)).toBe(0.5)
    expect(columnFactor(150, col, inside)).toBeGreaterThan(0.5)
    expect(columnFactor(150, col, inside)).toBeLessThan(1)
    expect(columnFactor(100, col, inside)).toBe(1)
  })

  it("with the pattern the same under the column, body text keeps its contrast on a digit's own pixels and muted text keeps most of it (the worst case is a glyph stroke exactly under a letter), on every level", () => {
    const themes = [
      { bg: [250, 250, 250], ink: [10, 10, 10], text: [10, 10, 10], muted: [113, 113, 122] },
      { bg: [32, 34, 38], ink: [230, 231, 235], text: [230, 231, 235], muted: [154, 156, 163] },
    ]
    for (const level of Object.values(BINARY_PRESETS)) {
      const worst = (level.baseAlpha + level.boostAlpha) * level.columnInside
      for (const t of themes) {
        expect(contrastOver(t.text, t.bg, t.ink, worst)).toBeGreaterThan(7)
        expect(contrastOver(t.muted, t.bg, t.ink, 0) - contrastOver(t.muted, t.bg, t.ink, worst)).toBeLessThan(2.2)
      }
    }
  })

  it("columnFactor with inside 0 hides the pattern under the column, with a soft fade at its edges", () => {
    const column = { left: 200, right: 800 }
    expect(columnFactor(500, column, 0)).toBe(0)
    expect(columnFactor(190, column, 0)).toBeGreaterThan(0)
    expect(columnFactor(190, column, 0)).toBeLessThan(0.1)
    expect(columnFactor(150, column, 0)).toBeGreaterThan(columnFactor(190, column, 0))
    expect(columnFactor(100, column, 0)).toBe(1)
  })
})
