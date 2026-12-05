import { describe, expect, it } from "vitest"
import { edgeId, entriesOf, idOf, parentOf, type CanvasModel } from "./model"

const node = (id: string, group?: string) => ({ id, title: id, kind: "screen", group })

describe("entriesOf", () => {
  it("lists the groups before the nodes when no order is given", () => {
    const model: CanvasModel = { nodes: [node("a"), node("b", "g")], groups: [{ id: "g", title: "G", collapsed: false }], edges: [] }
    expect(entriesOf(model).map(idOf)).toEqual(["g", "a", "b"])
  })

  it("follows the order, skips ids that name nothing and appends what the order left out", () => {
    const model: CanvasModel = { nodes: [node("a"), node("b"), node("c")], groups: [{ id: "g", title: "G", collapsed: true }], edges: [], order: ["c", "ghost", "a", "c"] }
    expect(entriesOf(model).map(idOf)).toEqual(["c", "a", "g", "b"])
  })

  it("tells where an entry stands", () => {
    const model: CanvasModel = { nodes: [node("a", "inner")], groups: [{ id: "inner", title: "I", collapsed: false, parent: "outer" }, { id: "outer", title: "O", collapsed: false }], edges: [] }
    const by = Object.fromEntries(entriesOf(model).map((e) => [idOf(e), parentOf(e)]))
    expect(by).toEqual({ inner: "outer", outer: undefined, a: "inner" })
  })

  it("names an edge by its ends unless it has an id", () => {
    expect(edgeId({ from: "a", to: "b" })).toBe("a>b")
    expect(edgeId({ id: "x", from: "a", to: "b" })).toBe("x")
  })
})
