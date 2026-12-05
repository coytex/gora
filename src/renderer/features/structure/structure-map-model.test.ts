import { describe, expect, it } from "vitest"
import { item, link, sampleItems, sampleUnits, sampleWire, unitItems } from "./structure-fixtures"
import { buildMapGraph, focusClosure, focusStarts, initialExpanded, isDense, processStarts, DENSE_EDGES } from "./structure-map-model"

const none = new Set<string>()
const ids = (graph: ReturnType<typeof buildMapGraph>) => graph.nodes.map((n) => n.id)

describe("map model", () => {
  it("folds endpoint groups and module groups into one node each; edges follow the folded nodes", () => {
    const items = [...sampleItems(), item("endpoint:GET /orders/{id}", { method: "GET", path: "/orders/{id}", resource: "orders" })]
    const g = buildMapGraph(sampleWire(), items, none)
    expect(ids(g)).toContain("group:endpoint:orders")
    expect(ids(g)).toContain("group:module:services")
    expect(ids(g)).not.toContain("endpoint:POST /orders")
    // module -> module inside one folded group disappears, the rest is re-pointed at the group
    expect(g.edges.map((e) => `${e.from} > ${e.to}`)).toEqual(expect.arrayContaining([
      "app:web > group:endpoint:orders",
      "group:endpoint:orders > group:module:services",
      "group:module:services > table:orders",
      "group:module:services > service:payments",
    ]))
    expect(g.edges.some((e) => e.from === e.to)).toBe(false)
  })

  it("an expanded group becomes a container with its members, edges attach to the members", () => {
    const g = buildMapGraph(sampleWire(), sampleItems(), new Set(["group:endpoint:orders", "group:module:services"]))
    const container = g.nodes.find((n) => n.id === "group:endpoint:orders")!
    expect(container.collapsed).toBe(false)
    expect(container.children).toEqual(["endpoint:POST /orders", "endpoint:GET /orders"])
    expect(g.nodes.find((n) => n.id === "endpoint:POST /orders")!.parent).toBe("group:endpoint:orders")
    expect(g.edges.map((e) => e.id)).toContain("module:services/orders>module:services/payments")
  })

  it("a group of one member is not a group", () => {
    const g = buildMapGraph({ nodes: [{ key: "endpoint:GET /a", kind: "endpoint", label: "GET /a", group: "a" }], edges: [] }, [item("endpoint:GET /a", { method: "GET", path: "/a", resource: "a" })], none)
    expect(g.groups).toEqual([])
    expect(ids(g)).toEqual(["endpoint:GET /a"])
  })

  it("plain title first, the technical label only when it differs; nodes without an item are neutral", () => {
    const items = [item("endpoint:POST /orders", { method: "POST", path: "/orders", summary: "Принять заказ", status: "live" }), item("table:orders", { name: "orders", status: "live" })]
    const g = buildMapGraph(sampleWire(), items, none)
    expect(g.leaves.get("endpoint:POST /orders")).toMatchObject({ title: "Принять заказ", tech: "POST /orders", status: "ok", known: true })
    expect(g.leaves.get("table:orders")).toMatchObject({ title: "orders", tech: null })
    expect(g.leaves.get("module:services/orders")).toMatchObject({ status: "ok", known: false, kind: "module" })
    expect(g.leaves.get("app:web")).toMatchObject({ status: "ok", known: false, kind: "app" })
  })

  it("draft link items become dashed edges; dangling ones are dropped; code edges are not doubled", () => {
    const g = buildMapGraph({ nodes: [], edges: [] }, sampleItems(), new Set(["group:endpoint:orders"]))
    const planned = g.edges.find((e) => e.to === "table:orders" && e.from === "endpoint:GET /orders")!
    expect(planned.planned).toBe(true)
    expect(planned.relations).toEqual(["reads"])
    expect(g.edges.find((e) => e.from === "endpoint:POST /orders")!.planned).toBe(false)
    expect(g.edges.some((e) => e.to === "table:ghost")).toBe(false)
    const wire = { nodes: [], edges: [{ id: "x", from: "endpoint:GET /orders", to: "table:orders", relation: "reads" as const, count: 3 }] }
    const doubled = buildMapGraph(wire, sampleItems(), new Set(["group:endpoint:orders"])).edges.filter((e) => e.from === "endpoint:GET /orders" && e.to === "table:orders")
    expect(doubled).toHaveLength(1)
    expect(doubled[0]!.planned).toBe(false)
  })

  it("foreign-key «references» links stay out of the map (they live in the data view)", () => {
    const items = [item("table:a"), item("table:b"), item("link:a>references>b", { kind: "link", status: "live", details: { from: "table:a", to: "table:b", relation: "references" } })]
    expect(buildMapGraph(null, items, none).edges).toEqual([])
  })

  it("parallel edges between two nodes merge into one, relations listed once and in a fixed order", () => {
    const wire = {
      nodes: [{ key: "endpoint:GET /a", kind: "endpoint" as const, label: "a" }, { key: "table:t", kind: "table" as const, label: "t" }],
      edges: [
        { id: "1", from: "endpoint:GET /a", to: "table:t", relation: "writes" as const, count: 2 },
        { id: "2", from: "endpoint:GET /a", to: "table:t", relation: "reads" as const, count: 1 },
      ],
    }
    const g = buildMapGraph(wire, [item("endpoint:GET /a", { method: "GET", path: "/a" }), item("table:t")], none)
    expect(g.edges).toHaveLength(1)
    expect(g.edges[0]).toMatchObject({ relations: ["reads", "writes"], count: 3 })
  })

  it("drops code nodes whose item was filtered out, and modules left without edges", () => {
    const visible = sampleItems().filter((i) => i.key !== "table:orders" && !(i.kind === "link" && i.details.to === "table:orders"))
    const g = buildMapGraph(sampleWire(), visible, none)
    expect(g.leaves.has("table:orders")).toBe(false)
    expect(g.edges.some((e) => e.to === "table:orders")).toBe(false)
  })

  it("opens expanded for a small structure and folded for a big one", () => {
    expect([...initialExpanded(sampleWire(), sampleItems())].sort()).toEqual(["group:endpoint:orders", "group:module:services"])
    const many = Array.from({ length: 20 }, (_, i) => item(`table:t${i}`, { name: `t${i}`, resource: i % 2 ? "even" : "odd" }))
    expect(initialExpanded(null, many).size).toBe(0)
  })

  it("keeps groups folded and says so when more than 400 nodes would show", () => {
    const wire = { nodes: Array.from({ length: 450 }, (_, i) => ({ key: `endpoint:GET /e${i}`, kind: "endpoint" as const, label: `e${i}`, group: "r" })), edges: [] }
    const items = wire.nodes.map((n, i) => item(n.key, { method: "GET", path: `/e${i}`, resource: "r" }))
    const open = new Set(["group:endpoint:r"])
    const g = buildMapGraph(wire, items, open)
    expect(g.tooMany).toBe(true)
    expect(g.nodes.find((n) => n.id === "group:endpoint:r")!.collapsed).toBe(true)
  })

  it("hides edges until hover above 24 merged edges", () => {
    const wire = { nodes: Array.from({ length: 30 }, (_, i) => ({ key: `table:t${i}`, kind: "table" as const, label: `t${i}` })), edges: Array.from({ length: 29 }, (_, i) => ({ id: `e${i}`, from: `table:t${i}`, to: `table:t${i + 1}`, relation: "calls" as const, count: 1 })) }
    const g = buildMapGraph(wire, wire.nodes.map((n) => item(n.key)), none)
    expect(g.edges.length).toBeGreaterThan(DENSE_EDGES)
    expect(isDense(g)).toBe(true)
    expect(isDense(buildMapGraph(sampleWire(), sampleItems(), none))).toBe(false)
  })
})

describe("path focus", () => {
  const edges = [
    { id: "a>e", from: "app", to: "e1" },
    { id: "e1>m", from: "e1", to: "m" },
    { id: "m>t", from: "m", to: "t" },
    { id: "e2>m", from: "e2", to: "m" },
    { id: "m>s", from: "m", to: "s" },
  ]
  it("follows the forward closure and the backward closure to the apps", () => {
    const f = focusClosure(edges, ["m"])
    expect([...f.nodes].sort()).toEqual(["app", "e1", "e2", "m", "s", "t"])
    expect([...f.edges].sort()).toEqual(["a>e", "e1>m", "e2>m", "m>s", "m>t"])
  })
  it("from an endpoint: downstream plus the app, not the sibling endpoint", () => {
    const f = focusClosure(edges, ["e1"])
    expect([...f.nodes].sort()).toEqual(["app", "e1", "m", "s", "t"])
    expect(f.edges.has("e2>m")).toBe(false)
  })
  it("survives cycles", () => {
    const f = focusClosure([{ id: "1", from: "a", to: "b" }, { id: "2", from: "b", to: "a" }], ["a"])
    expect([...f.nodes].sort()).toEqual(["a", "b"])
  })
  it("a process highlights the union of its endpoints' paths; a folded group stands for its members", () => {
    const g = buildMapGraph(sampleWire(), [...sampleItems(), item("endpoint:GET /orders/{id}", { method: "GET", path: "/orders/{id}", resource: "orders" })], new Set())
    expect(processStarts(g, ["endpoint:POST /orders", "endpoint:GET /orders", "endpoint:unknown"])).toEqual(["group:endpoint:orders"])
    const f = focusClosure(g.edges, processStarts(g, ["endpoint:POST /orders"]))
    expect(f.nodes.has("table:orders")).toBe(true)
    expect(f.nodes.has("app:web")).toBe(true)
    const open = buildMapGraph(sampleWire(), sampleItems(), new Set(["group:endpoint:orders"]))
    expect(processStarts(open, ["endpoint:POST /orders"])).toEqual(["endpoint:POST /orders"])
    expect(focusStarts(open, "group:endpoint:orders")).toEqual(["endpoint:POST /orders", "endpoint:GET /orders"])
    expect(focusStarts(open, "table:orders")).toEqual(["table:orders"])
  })

  it("without units (or with none passed) the graph is exactly what it was", () => {
    const expanded = initialExpanded(sampleWire(), sampleItems())
    const plain = buildMapGraph(sampleWire(), sampleItems(), expanded)
    expect(buildMapGraph(sampleWire(), sampleItems(), expanded, { units: [] })).toEqual(plain)
    expect(plain.units).toEqual([])
    expect(plain.nodes.some((n) => n.type === "unit")).toBe(false)
    expect([...plain.leaves.values()].every((l) => l.unit === null)).toBe(true)
    expect(ids(plain)).toContain("group:endpoint:orders")
    expect(initialExpanded(sampleWire(), sampleItems(), { units: [] })).toEqual(expanded)
  })
})

describe("map model with several own services", () => {
  const units = sampleUnits()
  const wire = { nodes: [], edges: [] }
  const openAll = () => initialExpanded(wire, unitItems(), { units })

  it("makes one container per service around its groups and leaves; outside services stay outside", () => {
    const g = buildMapGraph(wire, unitItems(), openAll(), { units })
    expect(g.units.map((u) => u.key)).toEqual(["api", "billing", "worker", "reports"])
    const node = (id: string) => g.nodes.find((n) => n.id === id)!
    expect(node("unit:api").type).toBe("unit")
    expect(node("unit:api").collapsed).toBe(false)
    // the resource grouping lives inside the service
    expect(node("unit:api").children).toEqual(["endpoint:api:GET /health", "group:endpoint:api/orders", "table:api:orders", "table:api:users", "queue:api:order-events"])
    expect(node("group:endpoint:api/orders").parent).toBe("unit:api")
    expect(node("endpoint:api:POST /orders").parent).toBe("group:endpoint:api/orders")
    expect(node("table:billing:invoices").parent).toBe("unit:billing")
    expect(node("service:stripe").parent).toBeUndefined()
    expect(g.leaves.get("service:stripe")!.unit).toBeNull()
    // a service with nothing read from it is still a box, folded
    expect(node("unit:reports").collapsed).toBe(true)
    expect(node("unit:reports").unit!.recognised).toBe(false)
  })

  it("the two /health endpoints never share a group across services", () => {
    const g = buildMapGraph(wire, unitItems(), openAll(), { units })
    expect(g.groups.map((x) => x.id)).toEqual(["group:endpoint:api/orders"])
    expect(g.leaves.get("endpoint:api:GET /health")!.unit).toBe("api")
    expect(g.leaves.get("endpoint:billing:GET /health")!.unit).toBe("billing")
    // without the unit level they would have been one group
    expect(buildMapGraph(wire, unitItems(), none).groups.map((x) => x.id)).toContain("group:endpoint:health")
  })

  it("draws links between services: item links between their leaves, the server summary between the containers, dashed when likely", () => {
    const g = buildMapGraph(wire, unitItems(), openAll(), { units })
    const edge = (id: string) => g.edges.find((e) => e.id === id)
    // the call is told by a link item, so the summary's «calls» is not drawn twice
    expect(edge("endpoint:api:POST /orders>endpoint:billing:POST /charge")!.relations).toEqual(["calls"])
    expect(g.edges.filter((e) => e.from === "unit:api" && e.to === "unit:billing")).toHaveLength(1)
    expect(edge("unit:api>unit:billing")).toMatchObject({ relations: ["reads"], likely: true })
    expect(edge("unit:api>unit:worker")).toMatchObject({ relations: ["publishes"], likely: false, count: 1 })
    expect(edge("endpoint:billing:POST /charge>service:stripe")!.likely).toBe(false)
  })

  it("folds a service into one node; edges follow it", () => {
    const g = buildMapGraph(wire, unitItems(), none, { units })
    expect(ids(g)).toEqual(["unit:api", "unit:billing", "unit:worker", "unit:reports", "service:stripe"])
    const between = g.edges.find((e) => e.id === "unit:api>unit:billing")!
    expect(between.relations).toEqual(["calls", "reads"])
    // one of the merged links is certain, so the line is solid
    expect(between.likely).toBe(false)
    expect(g.edges.map((e) => e.id)).toEqual(expect.arrayContaining(["unit:api>unit:worker", "unit:billing>service:stripe"]))
    expect(processStarts(g, ["endpoint:api:POST /orders"])).toEqual(["unit:api"])
    const open = buildMapGraph(wire, unitItems(), new Set(["unit:api"]), { units })
    expect(ids(open)).toContain("group:endpoint:api/orders")
    expect(ids(open)).not.toContain("endpoint:api:POST /orders")
    expect(focusStarts(open, "unit:api")).toEqual(["endpoint:api:GET /health", "group:endpoint:api/orders", "table:api:orders", "table:api:users", "queue:api:order-events"])
  })

  it("only the services passed in get a container (the service filter), and a filtered-out service leaves no empty box", () => {
    const billingOnly = unitItems().filter((i) => i.unit === "billing" || i.key === "service:stripe")
    const g = buildMapGraph(wire, billingOnly, none, { units: units.filter((u) => u.key === "billing") })
    expect(ids(g)).toEqual(["unit:billing", "service:stripe"])
    // api has endpoints, but the search hid them all: no box for it; reports has nothing at all: its box stays
    const noApi = buildMapGraph(wire, unitItems().filter((i) => i.unit !== "api"), none, { units })
    expect(noApi.units.map((u) => u.key)).toEqual(["billing", "worker", "reports"])
  })

  it("a big structure keeps the services open over folded groups", () => {
    const many = Array.from({ length: 24 }, (_, i) => item(`endpoint:${i % 2 ? "api" : "billing"}:GET /r${i % 4}/e${i}`, { method: "GET", path: `/r${i % 4}/e${i}`, resource: `r${i % 4}`, unit: i % 2 ? "api" : "billing" }))
    const exp = initialExpanded(wire, many, { units })
    // worker has tables, none of them among these items: no box for it
    expect([...exp].sort()).toEqual(["unit:api", "unit:billing", "unit:reports"])
    const g = buildMapGraph(wire, many, exp, { units })
    expect(g.nodes.filter((n) => n.type === "group").every((n) => n.collapsed && n.parent?.startsWith("unit:"))).toBe(true)
    expect(g.nodes.some((n) => n.type === "leaf")).toBe(false)
  })

  it("puts a code file into the service whose folder holds it", () => {
    const w = {
      nodes: [{ key: "module:services/billing/src/charge", kind: "module" as const, label: "charge", group: "services/billing/src", file: "services/billing/src/charge.ts" }],
      edges: [{ id: "m1", from: "endpoint:billing:POST /charge", to: "module:services/billing/src/charge", relation: "calls" as const, count: 1 }],
    }
    const g = buildMapGraph(w, unitItems(), none, { units })
    expect(g.leaves.get("module:services/billing/src/charge")!.unit).toBe("billing")
  })
})
