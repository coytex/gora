import { describe, expect, it } from "vitest"
import { diffRegions, type Bitmap } from "../shot-diff"

function page(width: number, height: number, blocks: Array<{ y: number; h: number; x?: number; w?: number; color: number }> = []): Bitmap {
  const data = new Uint8Array(width * height * 4).fill(255)
  for (const block of blocks) {
    for (let y = block.y; y < block.y + block.h; y++) {
      for (let x = block.x ?? 0; x < (block.x ?? 0) + (block.w ?? width); x++) {
        const i = (y * width + x) * 4
        data[i] = block.color
        data[i + 1] = block.color
        data[i + 2] = block.color
      }
    }
  }
  return { width, height, data }
}

describe("diffRegions", () => {
  it("finds nothing in equal pages", () => {
    const a = page(40, 100, [{ y: 10, h: 10, color: 0 }])
    expect(diffRegions(a, page(40, 100, [{ y: 10, h: 10, color: 0 }])).after).toEqual([])
  })

  it("outlines a changed place on pages of the same height", () => {
    const before = page(40, 200)
    const after = page(40, 200, [{ y: 80, h: 20, x: 10, w: 20, color: 0 }])
    const regions = diffRegions(before, after)
    expect(regions.after).toHaveLength(1)
    const box = regions.after[0]!
    expect(box.y).toBeLessThanOrEqual(80)
    expect(box.y + box.h).toBeGreaterThanOrEqual(100)
    expect(box.x).toBeLessThanOrEqual(10)
    expect(box.x + box.w).toBeGreaterThanOrEqual(30)
  })

  it("keeps far apart changes as separate outlines", () => {
    const before = page(40, 300)
    const after = page(40, 300, [{ y: 20, h: 10, color: 0 }, { y: 250, h: 10, color: 0 }])
    expect(diffRegions(before, after).after).toHaveLength(2)
  })

  it("outlines an added section, not everything below it", () => {
    const footer = { y: 0, h: 10, color: 100 }
    const before = page(40, 100, [{ y: 90, h: 10, color: 100 }])
    const after = page(40, 160, [{ y: 40, h: 60, color: 0 }, { y: 150, h: 10, color: 100 }])
    void footer
    const regions = diffRegions(before, after)
    expect(regions.after).toHaveLength(1)
    const box = regions.after[0]!
    expect(box.y).toBeLessThanOrEqual(40)
    expect(box.y + box.h).toBeLessThan(150)
    expect(regions.afterSize).toEqual({ w: 40, h: 160 })
  })
})
