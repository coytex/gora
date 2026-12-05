import { describe, expect, it } from "vitest"
import { fitMiddle, prettyAddress } from "../preview-address"

const mono = (text: string) => text.length * 7

describe("fitMiddle", () => {
  it("leaves an address that fits", () => {
    expect(fitMiddle("localhost:5371", 200, mono)).toBe("localhost:5371")
  })

  it("shortens from the middle and keeps the port at the end", () => {
    const out = fitMiddle("localhost:5371", 70, mono)
    expect(out).toContain("…")
    expect(out.endsWith("371")).toBe(true)
    expect(mono(out)).toBeLessThanOrEqual(70)
    expect(out.startsWith("loc")).toBe(true)
  })

  it("keeps the page of a long address visible", () => {
    const out = fitMiddle(prettyAddress("http://localhost:5371/menu/sourdough-loaf"), 150, mono)
    expect(out).toContain("…")
    expect(out.endsWith("-loaf")).toBe(true)
    expect(mono(out)).toBeLessThanOrEqual(150)
  })

  it("never returns more than the ellipsis for no room, and ignores an unmeasured width", () => {
    expect(fitMiddle("localhost:5371", 3, mono)).toBe("…")
    expect(fitMiddle("localhost:5371", 0, mono)).toBe("localhost:5371")
  })
})
