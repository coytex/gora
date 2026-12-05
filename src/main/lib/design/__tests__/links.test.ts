/** The server part of the «Связи» layer on a real structure view: a plan with a proposed card, a code snapshot with links and a flow map. */
import { describe, expect, it } from "vitest"
import type { DesignScreen } from "../../../../shared/design"
import { buildDesignLinks, indexLinks } from "../../../../shared/design-links"
import { emptyDesignScan, type DesignScan } from "../../../../shared/design-scan"
import type { CodeItem, LogicSnapshot } from "../../../../shared/structure"
import { applyPlanOps, saveLogic, saveSnapshot, setStructureEnabled } from "../../structure/kv-store"
import { memoryKv } from "../../structure/__tests__/memory-kv"
import { buildMapFor, buildStructureView } from "../../structure/view"
import { buildLinks, linksInputOf } from "../links"

const NOW = 1_700_000_000_000
const ev = [{ file: "src/api.ts", line: 3 }]
const endpoint = (method: string, path: string, over: Partial<CodeItem> = {}): CodeItem => ({
  key: `endpoint:${method} ${path.replace(/\{[^}]*\}/g, "{}")}`, kind: "endpoint", name: `${method} ${path}`, method: method as never, path, evidence: ev, confidence: "exact", origin: "extractor", ...over,
})
const tableItem = (name: string): CodeItem => ({ key: `table:${name}`, kind: "table", name, evidence: ev, confidence: "exact", origin: "extractor" })
const linkItem = (from: string, relation: "reads" | "writes", to: string): CodeItem => ({
  key: `link:${from}>${relation}>${to}`, kind: "link", name: `${from} ${relation} ${to}`, evidence: ev, confidence: "exact", origin: "extractor", details: { from, to, relation },
})

const screen = (slug: string, over: Partial<DesignScreen> = {}): DesignScreen => ({
  key: `screen:web/${slug}`, route: `/${slug}`, purpose: "", regions: [], states: [], data: [], actions: [], ...over,
})

function seed() {
  const kv = memoryKv()
  setStructureEnabled("p1", true, kv)
  saveSnapshot("p1", {
    v: 1, source: "main", root: "/r", extractedAt: NOW, durationMs: 1, filesScanned: 3, stacks: ["hono"], truncated: false, warnings: [],
    items: [
      endpoint("GET", "/api/orders"), endpoint("POST", "/api/orders/{id}/cancel"), endpoint("GET", "/api/health"),
      tableItem("orders"), tableItem("audit"),
      // the extractor's link card: the cancel endpoint writes audit
      linkItem("endpoint:POST /api/orders/{}/cancel", "writes", "table:audit"),
    ],
  }, kv)
  const logic: LogicSnapshot = {
    v: 1, source: "main", extractedAt: NOW, flows: [], apps: [], clientCalls: [], modules: [], truncated: false, warnings: [],
    edges: [
      { id: "e1", from: "endpoint:GET /api/orders", to: "table:orders", relation: "reads", count: 1, evidence: [], confidence: "exact" },
      { id: "e2", from: "endpoint:POST /api/orders/{}/cancel", to: "table:orders", relation: "writes", count: 2, evidence: [], confidence: "exact" },
      // not a request → table edge: ignored
      { id: "e3", from: "endpoint:GET /api/orders", to: "service:stripe", relation: "calls", count: 1, evidence: [], confidence: "exact" },
      { id: "e4", from: "endpoint:GET /api/health", to: "queue:jobs", relation: "publishes", count: 1, evidence: [], confidence: "exact" },
    ],
  }
  saveLogic("p1", logic, kv)
  // the server plan proposes a refund request and says it writes a new table
  applyPlanOps("p1", {
    mode: "propose",
    nodes: [{ kind: "endpoint", name: "Refund", method: "POST", path: "/api/orders/{id}/refund" }, { kind: "table", name: "refunds" }],
    links: [{ from: "POST /api/orders/{id}/refund", to: "table:refunds", relation: "writes" }],
  }, kv, NOW)
  return kv
}

function sources(kv: ReturnType<typeof memoryKv>, scan: DesignScan | null = null) {
  const view = buildStructureView("p1", NOW, { sqlite: kv })
  return { view, map: buildMapFor("p1", { sqlite: kv }, NOW), scan }
}

const screens: DesignScreen[] = [
  screen("orders", {
    data: [{ id: "list", reads: "endpoint:GET /api/orders" }],
    actions: [
      { id: "cancel", kind: "mutate", calls: "endpoint:POST /api/orders/:id/cancel", onSuccess: "x", onError: "y" },
      { id: "refund", kind: "mutate", calls: "endpoint:POST /api/orders/:id/refund", planned: true, onSuccess: "x", onError: "y" },
    ],
  }),
  screen("billing", { data: [{ id: "invoices", reads: "endpoint:GET /api/invoices", planned: true }] }),
]

describe("the layer on a real structure view", () => {
  const kv = seed()
  const wire = buildLinks({ screens }, sources(kv))
  const idx = indexLinks(wire)

  it("takes requests from the code and the plan, with the proposed card of the plan marked and reachable", () => {
    expect(wire.serverRead).toBe(true)
    expect(wire.requests.map((r) => r.label)).toEqual(["GET /api/health", "GET /api/invoices", "GET /api/orders", "POST /api/orders/{id}/cancel", "POST /api/orders/{id}/refund"])
    const refund = idx.requests.get("endpoint:POST /api/orders/{}/refund")!
    expect(refund).toMatchObject({ known: true, inPlan: true, inCode: false, planState: "proposed", serverKey: "endpoint:POST /api/orders/{}/refund", boundPlanned: true })
    expect(idx.requests.get("endpoint:GET /api/orders")).toMatchObject({ inCode: true, inPlan: false, planState: null })
    // a binding to a request that is nowhere stays, as an unknown request without a card
    expect(idx.requests.get("endpoint:GET /api/invoices")).toMatchObject({ known: false, serverKey: null })
  })

  it("derives the tables from the link cards (code and plan) and from the flow map, and nowhere else", () => {
    const edge = (from: string, rel: string, to: string) => wire.edges.find((e) => e.id === `${from}>${rel}>${to}`)
    expect(edge("endpoint:GET /api/orders", "reads", "table:orders")).toMatchObject({ planned: false })
    expect(edge("endpoint:POST /api/orders/{}/cancel", "writes", "table:orders")).toMatchObject({ planned: false })
    expect(edge("endpoint:POST /api/orders/{}/cancel", "writes", "table:audit")).toMatchObject({ planned: false })
    // the plan's link: planned, because the plan alone says it
    expect(edge("endpoint:POST /api/orders/{}/refund", "writes", "table:refunds")).toMatchObject({ planned: true })
    // a call to an outside service or a queue is not a table
    expect(wire.edges.filter((e) => e.to.startsWith("service:") || e.to.startsWith("queue:"))).toEqual([])
    expect(idx.screens.get("screen:web/orders")!.tables).toEqual(["table:audit", "table:orders", "table:refunds"])
    expect(idx.screens.get("screen:web/billing")!.tables).toEqual([])
    expect(wire.tables.map((t) => t.name)).toEqual(["audit", "orders", "refunds"])
  })

  it("finds the holes: an unknown request with its screens, a request no screen uses", () => {
    expect(wire.holes.map((h) => `${h.kind} ${h.subject}`)).toEqual([
      "request-unknown endpoint:GET /api/invoices",
      "request-unused endpoint:GET /api/health",
    ])
    expect(wire.holes[0]!.screens).toEqual(["screen:web/billing"])
  })

  it("matches a design reference to a request of the structure even when the address is written another way", () => {
    // ":id" in the design, "{id}" in the code: one request, not two
    expect(idx.requests.get("endpoint:POST /api/orders/{}/cancel")!.screens).toEqual(["screen:web/orders"])
    expect([...idx.requests.keys()].filter((k) => k.includes("cancel"))).toHaveLength(1)
  })
})

describe("what the structure has not read", () => {
  it("does not judge a request when the structure switch is off or nothing was read", () => {
    const off = memoryKv()
    const w = buildLinks({ screens }, sources(off))
    expect(w.serverRead).toBe(false)
    expect(w.holes).toEqual([])
    expect(w.requests.every((r) => !r.known)).toBe(true)
    // the screens' own requests are still listed
    expect(w.requests.map((r) => r.label)).toContain("GET /api/orders")
    const empty = memoryKv()
    setStructureEnabled("p1", true, empty)
    expect(buildLinks({ screens }, sources(empty)).serverRead).toBe(false)
  })
})

describe("the code scan", () => {
  it("an empty scan is read as no scan; a scan adds the confirmed bindings and the drift", () => {
    const kv = seed()
    const none = buildLinks({ screens }, sources(kv, emptyDesignScan(0)))
    expect(none.scanPresent).toBe(false)
    expect(none).toEqual(buildLinks({ screens }, sources(kv, null)))
    const scan: DesignScan = {
      ...emptyDesignScan(NOW),
      bindings: [{ id: "b1", screen: "screen:web/orders", endpoint: "endpoint:GET /api/orders", file: "app/orders/page.tsx", line: 4, matched: 1, unmatched: 0 }],
      drift: [{ id: "d1", status: "unplanned-call", subject: "screen:web/orders", message: "calls GET /api/other" }],
    }
    const withScan = buildLinks({ screens }, sources(kv, scan))
    expect(withScan.scanPresent).toBe(true)
    expect(withScan.holes).toEqual(none.holes)
    expect(withScan.edges.find((e) => e.id === "screen:web/orders>reads>endpoint:GET /api/orders")!.confirmed).toBe(true)
    expect(indexLinks(withScan).screens.get("screen:web/orders")!.drift).toEqual(["unplanned-call"])
  })
})

describe("a project of several services", () => {
  it("resolves a design reference to the one service that serves the address, and not when two do", () => {
    const kv = memoryKv()
    setStructureEnabled("p1", true, kv)
    saveSnapshot("p1", {
      v: 1, source: "main", root: "/r", extractedAt: NOW, durationMs: 1, filesScanned: 3, stacks: ["hono"], truncated: false, warnings: [],
      items: [
        endpoint("GET", "/orders", { key: "endpoint:api/GET /orders", unit: "api" }),
        endpoint("GET", "/orders", { key: "endpoint:admin/GET /orders", unit: "admin" }),
        endpoint("GET", "/invoices", { key: "endpoint:billing/GET /invoices", unit: "billing" }),
        tableItem("invoices"),
      ],
      units: [
        { key: "api", name: "api", dir: "services/api", runtime: "node", stacks: ["hono"], recognised: true, source: "workspace" },
        { key: "admin", name: "admin", dir: "services/admin", runtime: "node", stacks: ["hono"], recognised: true, source: "workspace" },
        { key: "billing", name: "billing", dir: "services/billing", runtime: "node", stacks: ["hono"], recognised: true, source: "workspace" },
      ],
    }, kv)
    expect(buildStructureView("p1", NOW, { sqlite: kv }).items.filter((i) => i.kind === "endpoint")).toHaveLength(3)
    const w = buildLinks({ screens: [screen("home", { data: [{ id: "o", reads: "endpoint:GET /orders" }, { id: "i", reads: "endpoint:GET /invoices" }, { id: "x", reads: "endpoint:billing/GET /invoices" }] })] }, sources(kv))
    const home = indexLinks(w).screens.get("screen:web/home")!
    // /invoices lives in one service only, so it is that request; /orders in two, so it stays unmatched (and is a hole)
    expect(home.requests).toEqual(["endpoint:GET /orders", "endpoint:billing/GET /invoices"])
    expect(w.holes.map((h) => h.id)).toContain("hole:request-unknown:endpoint:GET /orders")
    expect(w.requests.find((r) => r.key === "endpoint:billing/GET /invoices")).toMatchObject({ unit: "billing", known: true })
  })
})

describe("size budget on the server side", () => {
  it("makes the input and the layer of 400 screens and 600 requests inside a frame budget", () => {
    const kv = memoryKv()
    setStructureEnabled("p1", true, kv)
    const items: CodeItem[] = []
    for (let i = 0; i < 600; i++) items.push(endpoint(["GET", "POST", "PUT", "DELETE"][i % 4]!, `/api/res${i % 60}/item${i}`))
    for (let i = 0; i < 80; i++) items.push(tableItem(`t${i}`))
    items.forEach((it, i) => { if (i < 600) items.push(linkItem(it.key, i % 4 === 0 ? "reads" : "writes", `table:t${i % 80}`)) })
    saveSnapshot("p1", { v: 1, source: "main", root: "/r", extractedAt: NOW, durationMs: 1, filesScanned: 9, stacks: ["hono"], truncated: false, warnings: [], items: items.slice(0, 1000) }, kv)
    const view = buildStructureView("p1", NOW, { sqlite: kv })
    const big: DesignScreen[] = Array.from({ length: 400 }, (_, i) => screen(`s${i}`, {
      data: [0, 1, 2].map((k) => ({ id: `d${k}`, reads: `endpoint:${items[(i * 11 + k * 37) % 600]!.key.slice(9).replace(/\{\}/g, ":id")}` })),
      actions: [3, 4].map((k) => ({ id: `a${k}`, kind: "mutate" as const, calls: `endpoint:${items[(i * 11 + k * 37) % 600]!.key.slice(9)}`, onSuccess: "x", onError: "y" })),
    }))
    const started = performance.now()
    const input = linksInputOf({ screens: big }, { view, map: null, scan: null })
    const wire = buildDesignLinks(input)
    const ms = performance.now() - started
    expect(wire.screens).toHaveLength(400)
    expect(wire.requests.filter((r) => r.known).length).toBeGreaterThanOrEqual(550)
    expect(wire.tables.length).toBe(80)
    expect(wire.edges.length).toBeGreaterThan(2000)
    expect(ms).toBeLessThan(1500)
  })
})
