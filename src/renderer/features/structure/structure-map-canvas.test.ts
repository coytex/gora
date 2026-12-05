import { describe, expect, it } from "vitest"
import { entriesOf } from "./canvas/model"
import { sampleItems, sampleUnits, sampleWire, unitItems } from "./structure-fixtures"
import { bandOfKind, mapToCanvas, saidBy } from "./structure-map-canvas"
import { buildMapGraph, initialExpanded, unitNodeId } from "./structure-map-model"
import { translate } from "../../lib/i18n"

const t = (key: string, vars?: Record<string, string | number>) => translate(key, vars)

describe("the server map as a canvas model", () => {
  const items = sampleItems()
  const wire = sampleWire()
  const graph = buildMapGraph(wire, items, initialExpanded(wire, items))
  const model = mapToCanvas(graph, t)

  it("lists every displayed node and group once, in the order of the map", () => {
    expect(model.order).toEqual(graph.nodes.map((n) => n.id))
    expect(entriesOf(model).map((e) => (e.type === "node" ? e.node.id : e.group.id))).toEqual(graph.nodes.map((n) => n.id))
  })

  it("turns a leaf into a card: the kind or the address over the title, a status only when it is known", () => {
    const endpoint = model.nodes.find((n) => n.kind === "endpoint")!
    const leaf = graph.nodes.find((n) => n.id === endpoint.id)!.leaf!
    expect(endpoint.title).toBe(leaf.title)
    expect(endpoint.subtitleMono).toBe(!!leaf.tech)
    expect(endpoint.status).toBe(leaf.known ? leaf.status : undefined)
    const module = model.nodes.find((n) => n.kind === "module")
    if (module) expect(module).toMatchObject({ mono: true, selectable: false, status: undefined })
  })

  it("keeps who a node stands in and whether a group is folded", () => {
    for (const n of graph.nodes) {
      const node = model.nodes.find((x) => x.id === n.id)
      const group = model.groups!.find((x) => x.id === n.id)
      if (node) expect(node.group).toBe(n.parent)
      else {
        expect(group!.parent).toBe(n.parent)
        expect(group!.collapsed).toBe(!!n.collapsed)
      }
    }
  })

  it("counts what a group holds in words", () => {
    const folded = mapToCanvas(buildMapGraph(wire, items, new Set()), t)
    const group = folded.groups!.find((g) => g.kind === "endpoint")!
    expect(group.collapsed).toBe(true)
    expect(group.countLabel).toMatch(/\d/)
  })

  it("makes a service a frame with the unit's key in its data", () => {
    const units = sampleUnits()
    const withUnits = buildMapGraph(null, unitItems(), new Set([unitNodeId(units[0]!.key)]), { units })
    const out = mapToCanvas(withUnits, t)
    const unit = out.groups!.find((g) => g.kind === "unit")!
    expect(unit.frame).toBe(true)
    expect(unit.data).toMatchObject({ unitKey: units[0]!.key })
  })

  it("carries a link as a weak edge when it is only planned or a guess", () => {
    const planned = graph.edges.filter((e) => e.planned || e.likely)
    for (const e of planned) expect(model.edges.find((x) => x.id === e.id)!.weak).toBe(true)
    expect(model.edges).toHaveLength(graph.edges.length)
  })

  it("says a line by its relation and count, or by how many links when they are of several kinds", () => {
    expect(saidBy({ relations: ["reads"], count: 1 }, t)).toBe(t("structure.relation.reads"))
    expect(saidBy({ relations: ["reads"], count: 3 }, t)).toBe(`${t("structure.relation.reads")} · 3`)
    expect(saidBy({ relations: ["reads", "writes"], count: 2 }, t)).toBe(t("structure.summary.links", { count: 2 }))
  })

  it("puts who asks to the left and what is asked to the right", () => {
    expect([bandOfKind("app"), bandOfKind("endpoint"), bandOfKind("module"), bandOfKind("table"), bandOfKind("service"), bandOfKind("queue"), bandOfKind("unit")]).toEqual([0, 1, 1, 2, 2, 2, 1])
  })
})
