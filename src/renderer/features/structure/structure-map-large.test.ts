import { describe, expect, it } from "vitest"
import { layoutStructure, type LayoutSpecEdge, type LayoutSpecNode } from "./canvas/layout"
import { item } from "./structure-fixtures"
import { checkLayout, issueCount } from "./canvas/layout-check"
import { buildMapGraph, initialExpanded, LARGE_MAP, type MapWire } from "./structure-map-model"

/** 450 endpoints in 40 resources, 80 tables, 450 links: the shape of a real single-backend Flask project. */
function bigProject() {
  const items = []
  const nodes: MapWire["nodes"][number][] = []
  const edges: MapWire["edges"][number][] = []
  for (let i = 0; i < 450; i++) {
    const resource = `res${i % 40}`
    const key = `endpoint:GET /${resource}/${i}`
    items.push(item(key, { method: "GET", path: `/${resource}/${i}`, resource, status: "live", inCode: true }))
    nodes.push({ key, kind: "endpoint", label: `GET /${resource}/${i}`, group: resource })
    const table = `table:t${(i * 7) % 80}`
    edges.push({ id: `e${i}`, from: key, to: table, relation: i % 5 === 0 ? "writes" : "reads", count: 1 })
  }
  for (let t = 0; t < 80; t++) {
    items.push(item(`table:t${t}`, { name: `t${t}`, status: "live", inCode: true }))
    nodes.push({ key: `table:t${t}`, kind: "table", label: `t${t}` })
  }
  return { items, wire: { nodes, edges } satisfies MapWire }
}

describe("large map", () => {
  it("starts folded: resource groups plus one data group, aggregated edges, few nodes", () => {
    const { items, wire } = bigProject()
    const expanded = initialExpanded(wire, items)
    expect(expanded.size).toBe(0)
    const g = buildMapGraph(wire, items, expanded, { viaModules: true })
    expect(g.large).toBe(true)
    expect(g.nodes.length).toBe(41)
    expect(g.nodes.every((n) => n.type === "group" && n.collapsed)).toBe(true)
    expect(g.groups.find((x) => x.kind === "table")!.members).toHaveLength(80)
    expect(g.edges.length).toBeLessThanOrEqual(40)
    expect(g.edges.reduce((n, e) => n + e.count, 0)).toBe(450)
  })

  it("leaves no loose endpoints: the ungrouped ones fold into «Файлы сайта» and «Прочее»", () => {
    const { items, wire } = bigProject()
    const extra = [
      { key: "endpoint:GET /favicon.ico", path: "/favicon.ico" },
      { key: "endpoint:GET /img/{filename}", path: "/img/{filename}" },
      { key: "endpoint:GET /terms", path: "/terms" },
      { key: "endpoint:GET /verify", path: "/verify" },
    ]
    for (const e of extra) {
      items.push(item(e.key, { method: "GET", path: e.path, resource: null, status: "live", inCode: true }))
      wire.nodes.push({ key: e.key, kind: "endpoint", label: `GET ${e.path}` })
    }
    const g = buildMapGraph(wire, items, initialExpanded(wire, items), { viaModules: true })
    expect(g.nodes.every((n) => n.type === "group")).toBe(true)
    expect(g.groups.find((x) => x.id.endsWith("~files"))!.members.sort()).toEqual(["endpoint:GET /favicon.ico", "endpoint:GET /img/{filename}"])
    expect(g.groups.find((x) => x.id.endsWith("~misc"))!.members.sort()).toEqual(["endpoint:GET /terms", "endpoint:GET /verify"])
  })

  it("unfolding one group opens only that group", () => {
    const { items, wire } = bigProject()
    const g = buildMapGraph(wire, items, new Set(["group:endpoint:res3"]), { viaModules: true })
    expect(g.nodes.filter((n) => !n.collapsed && n.type === "group")).toHaveLength(1)
    expect(g.nodes.length).toBe(41 + 12)
  })

  it("a small map is not large and keeps its tables loose", () => {
    const g = buildMapGraph({ nodes: [], edges: [] }, [item("table:a", { name: "a" }), item("table:b", { name: "b" })], new Set())
    expect(g.large).toBe(false)
    expect(g.groups).toEqual([])
    expect(LARGE_MAP).toBe(60)
  })

  it("model plus layout of the folded map is quick and spreads over the width", async () => {
    const { items, wire } = bigProject()
    const started = performance.now()
    const g = buildMapGraph(wire, items, initialExpanded(wire, items), { viaModules: true })
    const nodes: LayoutSpecNode[] = g.nodes.map((n) => ({ id: n.id, w: 210, h: 46 }))
    const edges: LayoutSpecEdge[] = g.edges.map((e) => ({ id: e.id, from: e.from, to: e.to, label: { w: 60, h: 18 } }))
    const r = layoutStructure(nodes, edges, { aspect: 1.6 })
    const ms = performance.now() - started
    console.info(`large map: model + layout ${ms.toFixed(1)} ms, ${g.nodes.length} nodes, ${g.edges.length} edges`)
    expect(ms).toBeLessThan(2000)
    const issues = checkLayout(nodes, edges, r)
    expect(issueCount({ ...issues, missing: [] })).toBe(0)
    console.info(`large map: extent ${Math.round(issues.bbox.w)} x ${Math.round(issues.bbox.h)}, ratio ${(issues.bbox.w / issues.bbox.h).toFixed(2)}`)
    expect(issues.bbox.w / issues.bbox.h).toBeGreaterThan(0.8)
    expect(issues.bbox.w / issues.bbox.h).toBeLessThan(2.6)
    expect(r.edges.size).toBe(g.edges.length)
  })
})
