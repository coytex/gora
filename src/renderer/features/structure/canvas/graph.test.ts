import { describe, expect, it } from "vitest"
import { bundleEdges, DENSE_EDGES, focusClosure, focusStarts, gridSpecOf, isBusy, linesOf, MAX_CARD_LINES, type GraphEdgeLike, type GraphNodeLike } from "./graph"

const leaf = (id: string, parent?: string): GraphNodeLike => ({ id, type: "leaf", parent })
const edge = (from: string, to: string, relations: string[] = ["go"], extra: Partial<GraphEdgeLike> = {}): GraphEdgeLike => ({ id: `${from}>${to}`, from, to, relations, count: 1, planned: false, likely: false, ...extra })

describe("graph of the canvas", () => {
  it("is busy when large or when it has more links than DENSE_EDGES", () => {
    expect(isBusy({ edges: [] })).toBe(false)
    expect(isBusy({ edges: [], large: true })).toBe(true)
    expect(isBusy({ edges: Array.from({ length: DENSE_EDGES + 1 }) })).toBe(true)
    expect(isBusy({ edges: Array.from({ length: DENSE_EDGES }) })).toBe(false)
  })

  const nodes: GraphNodeLike[] = [
    { id: "svc", type: "unit", children: ["grp", "x"] },
    { id: "grp", type: "group", parent: "svc", children: ["a", "b"] },
    leaf("a", "grp"), leaf("b", "grp"), leaf("x", "svc"), leaf("out"),
  ]

  it("lifts every edge to the neighbours under the nearest shared container and merges them", () => {
    const edges = [edge("a", "out", ["reads"]), edge("b", "out", ["writes"], { count: 2 }), edge("a", "b"), edge("a", "x", ["calls"])]
    const bundles = bundleEdges({ nodes, edges }, ["reads", "writes", "calls", "go"])
    const by = Object.fromEntries(bundles.map((b) => [b.id, b]))
    expect(by["svc>out"]).toMatchObject({ count: 3, relations: ["reads", "writes"], members: ["a>out", "b>out"] })
    // two members of one open group are left out; a member and its service's other child stay
    expect(by["a>b"]).toBeUndefined()
    expect(by["grp>x"]).toMatchObject({ from: "grp", to: "x" })
  })

  it("draws the links of a looked-at card to the cards at the other ends, or lifted to containers when they are many", () => {
    const edges = [edge("a", "out"), edge("x", "out")]
    const few = linesOf({ nodes, edges }, ["a"])
    expect(few.map((l) => l.id)).toEqual(["a>out"])
    const many = Array.from({ length: 5 }, (_, i) => leaf(`o${i}`, "far"))
    const farNodes: GraphNodeLike[] = [...nodes, { id: "far", type: "group", children: many.map((m) => m.id) }, ...many]
    const lifted = linesOf({ nodes: farNodes, edges: many.map((m) => edge("a", m.id)) }, ["a"], 2)
    expect(lifted.map((l) => l.id)).toEqual(["a>far"])
    expect(lifted[0]!.count).toBe(5)
    expect(MAX_CARD_LINES).toBeGreaterThan(5)
  })

  it("lets an open container stand for everything inside it", () => {
    expect(focusStarts({ nodes }, "grp")).toEqual(["a", "b"])
    expect(focusStarts({ nodes }, "svc")).toEqual(["a", "b", "x"])
    expect(focusStarts({ nodes }, "out")).toEqual(["out"])
  })

  it("walks the path both ways and survives a cycle", () => {
    const f = focusClosure([edge("a", "b"), edge("b", "c"), edge("z", "a"), edge("c", "a")], ["b"])
    expect([...f.nodes].sort()).toEqual(["a", "b", "c", "z"])
  })

  it("orders a grid by the policy: rank, then the names of groups, then the order they came in", () => {
    const list: GraphNodeLike[] = [
      leaf("l1"),
      { id: "g-b", type: "group", children: ["m"] }, leaf("m", "g-b"),
      { id: "g-a", type: "group" },
      { id: "u", type: "unit" },
    ]
    const labels: Record<string, string> = { "g-a": "alpha", "g-b": "beta" }
    const spec = gridSpecOf({ nodes: list }, { band: (n) => (n.id === "l1" ? 2 : 1), rank: (n) => (n.type === "unit" ? 0 : n.type === "group" ? 1 : 3), label: (n) => labels[n.id] ?? null })
    expect(spec.map((s) => s.id)).toEqual(["u", "g-a", "g-b", "l1"])
    expect(spec.find((s) => s.id === "g-b")!.children!.map((c) => c.id)).toEqual(["m"])
    expect(spec.find((s) => s.id === "l1")!.band).toBe(2)
  })

  it("gives a node its own size", () => {
    const spec = gridSpecOf({ nodes: [leaf("a"), leaf("b")] }, { band: () => 1, rank: () => 3 }, 100, 40, (n) => (n.id === "b" ? { w: 200, h: 120 } : { w: 100, h: 40 }))
    expect(spec.map((s) => [s.w, s.h])).toEqual([[100, 40], [200, 120]])
  })
})
