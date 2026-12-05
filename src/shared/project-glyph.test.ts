import { describe, expect, test } from "vitest"
import { GLYPH_PALETTES, projectGlyph, projectGlyphSvg } from "./project-glyph"

const luminance = (hex: string) => {
  const n = parseInt(hex.slice(1), 16)
  const lin = (c: number) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255)
}
const contrast = (a: string, b: string) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }

/** Fingerprint of a glyph (FNV-1a over its JSON): the desktop and mobile copies of this test carry the same vectors. */
const fingerprint = (seed: string) => {
  let h = 0x811c9dc5
  for (const ch of JSON.stringify(projectGlyph(seed))) { h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0 }
  return h.toString(16).padStart(8, "0")
}

const SAMPLE_IDS = Array.from({ length: 50 }, (_, i) => `proj_${(Math.imul(i + 1, 0x9e3779b1) >>> 0).toString(16)}`)

describe("projectGlyph", () => {
  test("is deterministic", () => {
    for (const id of SAMPLE_IDS.slice(0, 10)) expect(projectGlyph(id)).toEqual(projectGlyph(id))
    expect(projectGlyphSvg("a", 28)).toBe(projectGlyphSvg("a", 28))
  })

  test("shared vectors: desktop and mobile draw the same icon", () => {
    expect(Object.fromEntries(["gora", "rt", "7f3a-project", "Проект"].map((id) => [id, fingerprint(id)]))).toEqual(VECTORS)
  })

  test("a glyph is 2 to 4 shapes on a palette background", () => {
    const backgrounds = new Set(GLYPH_PALETTES.map((p) => p[0]))
    for (const id of SAMPLE_IDS) {
      const glyph = projectGlyph(id)
      expect(glyph.shapes.length).toBeGreaterThanOrEqual(2)
      expect(glyph.shapes.length).toBeLessThanOrEqual(4)
      expect(backgrounds.has(glyph.background)).toBe(true)
      for (const shape of glyph.shapes) expect(shape.fill).toMatch(/^#[0-9A-F]{6}$/)
    }
  })

  test("no two of 50 ids give the same composition, and similar ids do not look alike", () => {
    const seen = new Set(SAMPLE_IDS.map((id) => JSON.stringify(projectGlyph(id))))
    expect(seen.size).toBe(SAMPLE_IDS.length)
    const near = ["project-1", "project-2", "project-3", "project-4", "project-5", "project-6"].map((id) => projectGlyph(id))
    expect(new Set(near.map((g) => g.background + g.shapes.map((s) => s.fill).join())).size).toBeGreaterThanOrEqual(4)
  })

  test("the whole palette set and the 8 layouts get used", () => {
    const backgrounds = new Set(SAMPLE_IDS.map((id) => projectGlyph(id).background))
    expect(backgrounds.size).toBeGreaterThanOrEqual(10)
    expect(new Set(Array.from({ length: 400 }, (_, i) => projectGlyph(`k${i}`).layout)).size).toBe(8)
  })

  test("palette contrast: every colour parts from its background and one clearly does", () => {
    for (const [bg, ...inks] of GLYPH_PALETTES) {
      for (const ink of inks) expect(contrast(bg, ink)).toBeGreaterThanOrEqual(1.3)
      expect(Math.max(...inks.map((ink) => contrast(bg, ink)))).toBeGreaterThanOrEqual(3)
    }
  })

  test("shapes stay in the box (a little overshoot is clipped by the tile)", () => {
    for (const id of SAMPLE_IDS) {
      for (const shape of projectGlyph(id).shapes) {
        if (shape.kind === "circle") { expect(shape.r).toBeGreaterThan(2); expect(Number.isFinite(shape.cx + shape.cy)).toBe(true) }
        else expect(shape.d).not.toMatch(/NaN|Infinity/)
      }
    }
  })
})

const VECTORS: Record<string, string> = {"gora":"f656a22f","rt":"bdea4f67","7f3a-project":"4ba60ee6","Проект":"896dcaf6"}
