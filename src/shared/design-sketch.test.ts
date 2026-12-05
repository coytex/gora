import { describe, expect, it } from "vitest"
import { kindOfComponent, kindOfRegion, regionOfAction, sketchOf, SKETCH_H, SKETCH_KINDS, SKETCH_W, type SketchRegionInput } from "./design-sketch"

const region = (id: string, uses: string[] = [], label?: string): SketchRegionInput => ({ id, uses, label })

describe("kindOfComponent", () => {
  it("reads the kind from the words of the slug", () => {
    const cases: Array<[string, string]> = [
      ["component:data-table", "table"], ["component:login-form", "form"], ["component:top-bar", "header"], ["component:side-nav", "sidebar"],
      ["component:revenue-chart", "chart"], ["component:order-list", "list"], ["component:confirm-dialog", "modal"], ["component:hero-image", "image"],
      ["component:status-card", "card"], ["component:primary-button", "button"], ["component:tabs", "tabs"], ["component:page-footer", "footer"],
      ["component:zzz", "text"],
    ]
    for (const [key, kind] of cases) expect(kindOfComponent(key), key).toBe(kind)
  })

  it("takes the first component of a region that says something, then the region's own words", () => {
    expect(kindOfRegion(region("main", ["component:zzz", "component:data-table"]))).toBe("table")
    expect(kindOfRegion(region("orders-list", []))).toBe("list")
    expect(kindOfRegion(region("x", [], "Фильтры search"))).toBe("form")
    expect(kindOfRegion(region("plain", []))).toBe("text")
    expect(SKETCH_KINDS.length).toBe(13)
  })
})

describe("sketchOf", () => {
  const screen = [region("top", ["component:top-bar"]), region("filters", ["component:filter-form"]), region("orders", ["component:data-table"]), region("totals", ["component:kpi-chart"])]

  it("is deterministic: the same regions give the same sketch", () => {
    expect(JSON.stringify(sketchOf({ regions: screen }))).toBe(JSON.stringify(sketchOf({ regions: screen })))
  })

  it("differs for different screens", () => {
    const other = sketchOf({ regions: [region("a", ["component:card"]), region("b", ["component:image"])] })
    expect(JSON.stringify(other)).not.toBe(JSON.stringify(sketchOf({ regions: screen })))
  })

  it("places a region once with its kind, inside the sheet, header on top and the table below it", () => {
    const sketch = sketchOf({ regions: screen })
    expect(sketch.w).toBe(SKETCH_W)
    expect(sketch.h).toBe(SKETCH_H)
    expect(sketch.regions.map((r) => r.id).sort()).toEqual(["filters", "orders", "top", "totals"])
    const by = Object.fromEntries(sketch.regions.map((r) => [r.id, r]))
    expect(by.top!.kind).toBe("header")
    expect(by.top!.y).toBeLessThan(by.orders!.y)
    for (const s of sketch.shapes) {
      expect(s.x).toBeGreaterThanOrEqual(0)
      expect(s.y).toBeGreaterThanOrEqual(0)
      expect(s.x + s.w).toBeLessThanOrEqual(SKETCH_W + 0.01)
      expect(s.y + s.h).toBeLessThanOrEqual(SKETCH_H + 0.01)
    }
  })

  it("keeps a sidebar left, a footer at the bottom and a modal over the middle", () => {
    const sketch = sketchOf({ regions: [region("nav", ["component:sidebar"]), region("body", ["component:card"]), region("foot", ["component:footer"]), region("ask", ["component:dialog"])] })
    const by = Object.fromEntries(sketch.regions.map((r) => [r.id, r]))
    expect(by.nav!.x).toBeLessThan(by.body!.x)
    expect(by.foot!.y).toBeGreaterThan(by.body!.y)
    expect(by.ask!.x).toBeGreaterThan(by.nav!.x)
    expect(by.ask!.w).toBeLessThan(SKETCH_W)
  })

  it("draws a skeleton for a screen with no regions, and stays small for a screen with many", () => {
    const empty = sketchOf({ regions: [] })
    expect(empty.regions).toEqual([])
    expect(empty.shapes.length).toBeGreaterThan(3)
    const many = sketchOf({ regions: Array.from({ length: 30 }, (_, i) => region(`r${i}`, ["component:data-table"])) })
    expect(many.regions).toHaveLength(30)
    expect(many.shapes.length).toBeLessThan(900)
    for (const s of many.shapes) expect(s.w > 0 && s.h > 0).toBe(true)
  })

  it("tags the shapes of a block with its region", () => {
    const sketch = sketchOf({ regions: [region("orders", ["component:data-table"])] })
    expect(sketch.shapes.filter((s) => s.region === "orders").length).toBeGreaterThan(3)
    expect(sketch.shapes.some((s) => s.region === undefined)).toBe(true)
  })
})

describe("regionOfAction", () => {
  const regions = [region("header", ["component:top-bar"]), region("orders", ["component:data-table"], "Заказы"), region("compose", ["component:order-form"])]

  it("prefers a region that shares a word with the action", () => {
    expect(regionOfAction(regions, { id: "open-orders", kind: "navigate" })).toBe("orders")
    expect(regionOfAction(regions, { id: "go", label: "Заказы", kind: "navigate" })).toBe("orders")
  })

  it("falls back to the kind of region that fits the kind of action", () => {
    expect(regionOfAction(regions, { id: "settings", kind: "navigate" })).toBe("header")
    expect(regionOfAction(regions, { id: "cancel", kind: "mutate" })).toBe("compose")
    expect(regionOfAction(regions, { id: "zzz", kind: "local" })).toBe("compose")
  })

  it("is null without regions and the first region when nothing fits", () => {
    expect(regionOfAction([], { id: "a", kind: "local" })).toBeNull()
    expect(regionOfAction([region("only", ["component:zzz"])], { id: "a", kind: "mutate" })).toBe("only")
  })
})
