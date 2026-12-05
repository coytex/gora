import { describe, expect, it } from "vitest"
import { foldCanvas } from "./fold"
import { idOf, entriesOf, type CanvasModel } from "./model"

const n = (id: string, group?: string) => ({ id, title: id, kind: "screen", group })
const full: CanvasModel = {
  nodes: [n("s1", "orders"), n("s2", "orders"), n("s3", "cart"), n("s4"), n("api")],
  groups: [{ id: "shop", title: "Shop", collapsed: false }, { id: "orders", title: "Orders", collapsed: false, parent: "shop" }, { id: "cart", title: "Cart", collapsed: false, parent: "shop" }],
  edges: [
    { from: "s1", to: "s2", label: "open" },
    { from: "s1", to: "s3", label: "buy", relations: ["go"] },
    { from: "s2", to: "s3", label: "buy", relations: ["go"], weak: true },
    { from: "s4", to: "api", weak: true },
  ],
  order: ["shop", "orders", "s1", "s2", "cart", "s3", "s4", "api"],
}

describe("foldCanvas", () => {
  it("keeps everything when all groups are open", () => {
    const open = new Set(["shop", "orders", "cart"])
    const out = foldCanvas(full, open)
    expect(entriesOf(out).map(idOf)).toEqual(full.order)
    expect(out.groups!.every((g) => !g.collapsed)).toBe(true)
    expect(out.edges).toHaveLength(4)
  })

  it("folds a group into one card, hiding its members and the groups inside", () => {
    const out = foldCanvas(full, new Set(["shop"]))
    expect(entriesOf(out).map(idOf)).toEqual(["shop", "orders", "cart", "s4", "api"])
    expect(out.groups!.map((g) => [g.id, g.collapsed])).toEqual([["shop", false], ["orders", true], ["cart", true]])
    const shut = foldCanvas(full, new Set())
    expect(entriesOf(shut).map(idOf)).toEqual(["shop", "s4", "api"])
  })

  it("runs an edge of a hidden member to the folded group, merging what ends in the same place", () => {
    const out = foldCanvas(full, new Set(["shop"]))
    const byId = Object.fromEntries(out.edges.map((e) => [e.id, e]))
    // s1>s2 is inside "orders" and disappears; s1>s3 and s2>s3 both become orders>cart
    expect(Object.keys(byId).sort()).toEqual(["orders>cart", "s4>api"])
    expect(byId["orders>cart"]).toMatchObject({ from: "orders", to: "cart", count: 2, label: "buy", relations: ["go"], weak: false })
    expect(byId["s4>api"]!.weak).toBe(true)
  })

  it("drops the label of a merged line that says different things and keeps a highlighted path", () => {
    const model: CanvasModel = {
      nodes: [n("a", "g"), n("b", "g"), n("c")],
      groups: [{ id: "g", title: "G", collapsed: true }],
      edges: [{ from: "a", to: "c", label: "one" }, { from: "b", to: "c", label: "two", tone: "accent" }],
    }
    const out = foldCanvas(model, new Set())
    expect(out.edges).toHaveLength(1)
    expect(out.edges[0]).toMatchObject({ from: "g", to: "c", count: 2, tone: "accent" })
    expect(out.edges[0]!.label).toBeUndefined()
  })
})
