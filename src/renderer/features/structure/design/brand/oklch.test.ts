import { describe, expect, it } from "vitest"
import { contrast, luminance, oklchStringToSrgb, oklchToHex, oklchToSrgb, readableOn } from "./oklch"

describe("oklchToSrgb", () => {
  it("maps the endpoints exactly: black, white", () => {
    expect(oklchToSrgb(0, 0, 0).hex).toBe("#000000")
    expect(oklchToSrgb(1, 0, 0).hex).toBe("#ffffff")
    expect(oklchToSrgb(1, 0.4, 120).hex).toBe("#ffffff")
    expect(oklchToSrgb(0, 0.4, 120).hex).toBe("#000000")
  })

  it("matches reference values of CSS Color 4 (within a step of rounding)", () => {
    const near = (hex: string, want: [number, number, number]) => {
      const got = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
      got.forEach((v, i) => expect(Math.abs(v - want[i]!), `${hex} vs ${want}`).toBeLessThanOrEqual(2))
    }
    near(oklchToSrgb(0.627955, 0.257683, 29.2339).hex, [255, 0, 0]) // sRGB red
    near(oklchToSrgb(0.866458, 0.294827, 142.495).hex, [0, 255, 0]) // sRGB green
    near(oklchToSrgb(0.452014, 0.313214, 264.052).hex, [0, 0, 255]) // sRGB blue
    near(oklchToSrgb(0.5, 0, 0).hex, [99, 99, 99]) // a neutral mid grey
  })

  it("keeps a neutral colour neutral, whatever the hue says", () => {
    const grey = oklchToSrgb(0.7, 0, 200)
    expect(grey.r).toBe(grey.g)
    expect(grey.g).toBe(grey.b)
    expect(grey.mapped).toBe(false)
  })

  it("brings an out-of-gamut colour into sRGB by lowering chroma, not by clipping channels", () => {
    // very chromatic and light: no sRGB colour has this lightness and chroma
    const out = oklchToSrgb(0.9, 0.4, 264)
    expect(out.mapped).toBe(true)
    for (const v of [out.r, out.g, out.b]) {
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(255)
    }
    // the mapped colour keeps the lightness: it is as light as the request, not darker or lighter
    const same = oklchToSrgb(0.9, 0.05, 264)
    expect(Math.abs(luminance(out) - luminance(same))).toBeLessThan(0.05)
    // and keeps the hue family: blue stays the strongest channel
    expect(out.b).toBeGreaterThanOrEqual(out.r)
    expect(out.b).toBeGreaterThanOrEqual(out.g)
    // a channel clip of the same input would have saturated; the mapped colour is not a pure primary
    expect(out.hex).not.toBe("#0000ff")
  })

  it("does not map a colour that already fits", () => {
    expect(oklchToSrgb(0.62, 0.19, 264).mapped).toBe(false)
  })

  it("is safe with strange input", () => {
    for (const [l, c, h] of [[Number.NaN, 0.1, 10], [0.5, Number.NaN, 10], [0.5, 0.1, Number.NaN], [-1, 0.1, 10], [2, 0.1, 10], [0.5, -0.3, 10], [0.5, 0.1, -90], [0.5, 0.1, 720], [0.5, Infinity, 10]] as const) {
      const out = oklchToSrgb(l, c, h)
      expect(out.hex, `${l} ${c} ${h}`).toMatch(/^#[0-9a-f]{6}$/)
    }
    expect(oklchToSrgb(0.5, 0.1, -90).hex).toBe(oklchToSrgb(0.5, 0.1, 270).hex)
  })

  it("carries alpha into the hex only when it is not opaque", () => {
    expect(oklchToSrgb(0.5, 0.1, 40, 1).hex).toHaveLength(7)
    const half = oklchToSrgb(0.5, 0.1, 40, 0.5)
    expect(half.hex).toHaveLength(9)
    expect(half.hex.endsWith("80")).toBe(true)
    expect(half.alpha).toBe(0.5)
  })
})

describe("oklchStringToSrgb and oklchToHex", () => {
  it("reads the contract's string forms: unit lightness, percent lightness, alpha, deg", () => {
    expect(oklchToHex("oklch(0.62 0.19 264)")).toBe(oklchStringToSrgb("oklch(62% 0.19 264deg)")!.hex)
    expect(oklchStringToSrgb("oklch(0.5 0.1 40 / 50%)")!.alpha).toBe(0.5)
  })

  it("returns null or the fallback for what is not an OKLch colour", () => {
    expect(oklchStringToSrgb("#ff0000")).toBeNull()
    expect(oklchStringToSrgb("oklch(2 0 0)")).toBeNull()
    expect(oklchToHex("blue")).toBe("#808080")
    expect(oklchToHex("blue", "#000000")).toBe("#000000")
  })
})

describe("contrast helpers", () => {
  it("measures black on white as 21 and a colour on itself as 1", () => {
    const black = oklchToSrgb(0, 0, 0), white = oklchToSrgb(1, 0, 0)
    expect(contrast(black, white)).toBeCloseTo(21, 0)
    expect(contrast(white, white)).toBeCloseTo(1, 5)
  })

  it("picks the text colour that reads on a fill", () => {
    expect(readableOn(oklchToSrgb(0.2, 0.05, 260))).toBe("#ffffff")
    expect(readableOn(oklchToSrgb(0.95, 0.02, 100))).toBe("#0a0a0a")
  })
})
