import { describe, expect, it } from "vitest"
import { colorDelta, parseColor, sameColor, toHex, toOklab } from "../colors"

describe("colors", () => {
  it("reads hex, rgb, hsl, named and transparent", () => {
    expect(parseColor("#0034ff")).toEqual({ r: 0, g: 52, b: 255, a: 1 })
    expect(parseColor("#03f")).toEqual({ r: 0, g: 51, b: 255, a: 1 })
    expect(parseColor("#0034ff80")?.a).toBeCloseTo(0.502, 2)
    expect(parseColor("rgb(0 52 255)")).toEqual({ r: 0, g: 52, b: 255, a: 1 })
    expect(parseColor("rgba(0, 52, 255, 0.5)")).toEqual({ r: 0, g: 52, b: 255, a: 0.5 })
    expect(parseColor("rgb(0 52 255 / 50%)")?.a).toBe(0.5)
    expect(parseColor("hsl(120 100% 25%)")).toEqual({ r: 0, g: 128, b: 0, a: 1 })
    expect(parseColor("white")).toEqual({ r: 255, g: 255, b: 255, a: 1 })
    expect(parseColor("transparent")?.a).toBe(0)
  })

  it("converts OKLch both ways within rounding", () => {
    const c = parseColor("oklch(0.55 0.22 264)")!
    expect(toHex(c)).toMatch(/^#[0-9a-f]{6}$/)
    const lab = toOklab(parseColor("#0034ff")!)
    const lch = `oklch(${lab.l.toFixed(4)} ${Math.hypot(lab.a, lab.b).toFixed(4)} ${((Math.atan2(lab.b, lab.a) * 180) / Math.PI + 360) % 360})`
    expect(sameColor("#0034ff", lch)).toBe(true)
    expect(toHex(parseColor("oklch(1 0 0)")!)).toBe("#ffffff")
    expect(toHex(parseColor("oklch(0 0 0)")!)).toBe("#000000")
  })

  it("reads a bare HSL triplet only when asked", () => {
    expect(parseColor("222.2 47.4% 11.2%")).toBeNull()
    expect(toHex(parseColor("0 0% 100%", { hslTriplet: true })!)).toBe("#ffffff")
    expect(toHex(parseColor("222.2 47.4% 11.2%", { hslTriplet: true })!)).toBe("#0f172a")
  })

  it("refuses what is not a literal colour", () => {
    for (const v of ["var(--x)", "currentColor", "color-mix(in oklab, red, blue)", "12px", "hsl(var(--primary))", "rgb(var(--x) / 0.5)", "", "#12"]) expect(parseColor(v)).toBeNull()
  })

  it("compares within a tolerance in OKLab, not by text", () => {
    expect(sameColor("#0034ff", "#0034ff")).toBe(true)
    expect(sameColor("#0034ff", "#0035ff")).toBe(true)
    expect(sameColor("#0034ff", "rgb(0, 52, 255)")).toBe(true)
    expect(sameColor("#0034ff", "#0050ff")).toBe(false)
    expect(sameColor("#ffffff", "#000000")).toBe(false)
    expect(sameColor("#fff", "not a colour")).toBe(false)
    expect(colorDelta(parseColor("#fff")!, parseColor("#fff")!)).toBe(0)
    expect(colorDelta(parseColor("#fff")!, parseColor("#fffe")!)).toBeGreaterThan(0)
  })
})
