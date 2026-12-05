import { describe, expect, it } from "vitest"
import { item } from "./structure-fixtures"
import { absoluteRects, type LayoutResult, type LayoutSpecEdge, type Pt } from "./canvas/layout"
import { checkLayout, segmentHits, type LayoutIssues } from "./canvas/layout-check"
import { CONTROLS_STRIP, fitViewport, MIN_FIT_ZOOM } from "./canvas/graph-canvas"
import { GRID_COL_GAP, GRID_ROW_GAP, layoutGrid, type GridSpecNode } from "./canvas/grid"
import { buildErModel, groupTables } from "./structure-er-model"
import { buildMapGraph, bundleEdges, gridSpecOf, initialExpanded, isBusy, linesOf, MAX_CARD_LINES, type DisplayNode, type MapWire } from "./structure-map-model"
import { routeAround } from "./canvas/route"
import { plainTitle } from "./structure-deviation"

/**
 * The size and shape of the owner's biggest project: 14 parts with 450 actions that read and write 80 tables (code),
 * and a plan on top that is not in code yet: 65 services and queues with 600 links from the actions, between the
 * services and down to the tables.
 */
function contourLike() {
  const items = []
  const nodes: MapWire["nodes"][number][] = []
  const edges: MapWire["edges"][number][] = []
  const endpoints: string[] = []
  for (let i = 0; i < 450; i++) {
    const resource = `part${i % 14}`
    const key = `endpoint:GET /${resource}/${i}`
    endpoints.push(key)
    items.push(item(key, { method: "GET", path: `/${resource}/${i}`, resource, status: "live", inCode: true }))
    nodes.push({ key, kind: "endpoint", label: `GET /${resource}/${i}`, group: resource })
    for (const t of [(i * 7) % 80, (i * 13 + 5) % 80]) edges.push({ id: `e${i}-${t}`, from: key, to: `table:t${t}`, relation: i % 5 === 0 ? "writes" : "reads", count: 1 })
  }
  for (let t = 0; t < 80; t++) {
    items.push(item(`table:t${t}`, { name: `t${t}`, status: "live", inCode: true }))
    nodes.push({ key: `table:t${t}`, kind: "table", label: `t${t}` })
  }
  const planned: string[] = []
  for (let s = 0; s < 65; s++) {
    const key = s < 62 ? `service:s${s}` : `queue:q${s}`
    planned.push(key)
    items.push(item(key, { name: `s${s}`, status: "draft" }))
  }
  const seen = new Set<string>()
  const plan = (from: string, to: string, relation: "calls" | "reads" | "writes") => {
    const key = `link:${from}>${relation}>${to}`
    if (from === to || seen.has(key)) return
    seen.add(key)
    items.push(item(key, { kind: "link", status: "draft", details: { from, to, relation } }))
  }
  for (let i = 0; i < 400; i++) plan(endpoints[(i * 11) % 450]!, planned[(i * 3) % 65]!, "calls")
  for (let i = 0; i < 120; i++) plan(planned[i % 65]!, planned[(i * 7 + 3) % 65]!, "calls")
  for (let i = 0; i < 90; i++) plan(planned[(i * 5) % 65]!, `table:t${(i * 9) % 80}`, i % 2 ? "writes" : "reads")
  return { items, wire: { nodes, edges } satisfies MapWire, links: seen.size }
}

/** The two panels the owner looks at: the dock and the full-size one, less the 16 px around and the strip of controls. */
const PANELS = [[454, 487], [1143, 637]] as const
const room = (w: number, h: number) => ({ width: w - 32, height: h - CONTROLS_STRIP - 32 })
const STREETS = { streetX: GRID_COL_GAP / 2, streetY: GRID_ROW_GAP / 2 }

/** Median of a few runs: one slow run on a busy machine must not fail the bound. */
function timed<T>(run: () => T): { ms: number; value: T } {
  const times: number[] = []
  let value = run()
  for (let i = 0; i < 5; i++) { const started = performance.now(); value = run(); times.push(performance.now() - started) }
  return { ms: times.sort((a, b) => a - b)[2]!, value }
}
/** What must never be seen: cards on each other, members out of their frame, a line through a card or a header, a slanted or a lost line. */
function hard(i: LayoutIssues): string[] {
  return [...i.cardOverlaps, ...i.membersOutside, ...i.edgesThroughCards, ...i.edgesThroughHeaders, ...i.diagonal, ...i.missing]
}
function checkGrid(nodes: GridSpecNode[], result: LayoutResult, lines: readonly { id: string; from: string; to: string }[] = [], routes: ReadonlyMap<string, Pt[]> = new Map()) {
  const edges: LayoutSpecEdge[] = lines.map((l) => ({ id: l.id, from: l.from, to: l.to }))
  return checkLayout(nodes, edges, { nodes: result.nodes, edges: new Map([...routes].map(([id, points]) => [id, { points }])) })
}

describe("a map of the owner's biggest project", () => {
  const { items, wire, links } = contourLike()

  it("is that big: 450 actions, 80 tables, 65 planned services and queues, about 600 planned links", () => {
    expect(links).toBeGreaterThan(540)
    const g = buildMapGraph(wire, items, new Set(), { viaModules: true })
    expect(g.leaves.size).toBe(450 + 80 + 65)
  })

  it("opens as structure: fourteen parts, «Данные», the outside services and queues as one tile each; no line is drawn until a tile is looked at", () => {
    const g = buildMapGraph(wire, items, initialExpanded(wire, items), { viaModules: true })
    expect(g.nodes.every((n) => n.type === "group" && n.collapsed)).toBe(true)
    expect(g.nodes.map((n) => n.group!.kind).sort().join()).toBe([...Array(14).fill("endpoint"), "queue", "service", "table"].sort().join())
    expect(g.groups.find((x) => x.kind === "service")!.status).toBe("planned")
    expect(isBusy(g)).toBe(true)
    // what is planned does not dominate: of the lines between the tiles only those of what is built could show at rest
    const built = bundleEdges(g).filter((l) => !l.planned && !l.likely)
    expect(built.length).toBe(14)
    expect(built.every((l) => l.to === "group:table:data")).toBe(true)
  })

  it("the folded map is a clean grid that shows whole, at a readable size, in the dock panel and in the full panel, in a few milliseconds", () => {
    const g = buildMapGraph(wire, items, initialExpanded(wire, items), { viaModules: true })
    const nodes = gridSpecOf(g)
    // who asks to the left, what is asked to the right
    expect(nodes.filter((n) => n.band === 2).map((n) => n.id).sort()).toEqual(["group:queue:all", "group:service:all", "group:table:data"])
    for (const [w, h] of PANELS) {
      const { ms, value: r } = timed(() => layoutGrid(nodes, room(w, h)))
      const issues = checkGrid(nodes, r)
      expect(hard(issues)).toEqual([])
      const view = fitViewport(issues.bbox, w, h, MIN_FIT_ZOOM, CONTROLS_STRIP)
      console.info(`contour folded ${w}x${h}: ${nodes.length} tiles, ${ms.toFixed(1)} ms, extent ${Math.round(issues.bbox.w)}x${Math.round(issues.bbox.h)}, zoom ${view.zoom.toFixed(2)}`)
      expect(ms).toBeLessThan(150)
      // the whole of it, not a corner, and big enough to read the names in full
      expect(view.zoom).toBeGreaterThan(0.55)
      expect(issues.bbox.w * view.zoom).toBeLessThanOrEqual(w - 31)
      expect(issues.bbox.h * view.zoom).toBeLessThanOrEqual(h - CONTROLS_STRIP - 31)
      // under the strip of controls, never behind it
      expect(view.y + issues.bbox.y * view.zoom).toBeGreaterThanOrEqual(CONTROLS_STRIP)
    }
  })

  it("a tile under the pointer shows its links: one line to each neighbour with the count, around every card, in a few milliseconds", () => {
    const g = buildMapGraph(wire, items, initialExpanded(wire, items), { viaModules: true })
    const nodes = gridSpecOf(g)
    const r = layoutGrid(nodes, room(1143, 637))
    const { rects, containers } = absoluteRects(nodes, r)
    for (const start of ["group:endpoint:part3", "group:table:data", "group:service:all"]) {
      const lines = linesOf(g, [start])
      expect(lines.length).toBeGreaterThan(0)
      expect(lines.every((l) => l.from === start || l.to === start)).toBe(true)
      const routed = timed(() => routeAround(rects, containers, lines, STREETS))
      expect(routed.ms).toBeLessThan(150)
      expect(routed.value.size).toBe(lines.length)
      expect(hard(checkGrid(nodes, r, lines, routed.value))).toEqual([])
    }
    // a part reads and writes the data: one line that says how many links it stands for
    const toData = linesOf(g, ["group:endpoint:part3"]).find((l) => l.to === "group:table:data")!
    expect(toData.count).toBeGreaterThan(30)
    expect(toData.planned).toBe(false)
  })

  it("opening groups keeps the order of the tiles, the grid stays clean, and it is laid out within the time a frame may take", () => {
    const folded = gridSpecOf(buildMapGraph(wire, items, new Set(), { viaModules: true })).map((n) => n.id)
    const open = new Set(["group:endpoint:part0", "group:service:all", "group:table:data"])
    const g = buildMapGraph(wire, items, open, { viaModules: true })
    expect(g.edges.length).toBeGreaterThan(300)
    const nodes = gridSpecOf(g)
    expect(nodes.map((n) => n.id)).toEqual(folded)
    for (const [w, h] of PANELS) {
      const { ms, value: r } = timed(() => layoutGrid(nodes, room(w, h)))
      console.info(`contour open ${w}x${h}: ${g.nodes.length} nodes, ${ms.toFixed(1)} ms`)
      expect(ms).toBeLessThan(150)
      expect(hard(checkGrid(nodes, r))).toEqual([])
    }

    // a picked action: its own links, each to the very card at the other end
    const r = layoutGrid(nodes, room(1143, 637))
    const { rects, containers } = absoluteRects(nodes, r)
    const action = g.nodes.find((n) => n.parent === "group:endpoint:part0")!.id
    const own = linesOf(g, [action])
    expect(own.length).toBeGreaterThan(1)
    expect(own.length).toBeLessThanOrEqual(MAX_CARD_LINES)
    expect(own.every((l) => l.from === action)).toBe(true)
    const routes = routeAround(rects, containers, own, STREETS)
    expect(routes.size).toBe(own.length)
    expect(hard(checkGrid(nodes, r, own, routes))).toEqual([])
    for (const l of own) {
      const pts = routes.get(l.id)!
      const from = rects.get(l.from)!
      const to = containers.has(l.to) ? { ...rects.get(l.to)!, h: 28 } : rects.get(l.to)!
      expect(pts[0]!.y).toBeGreaterThanOrEqual(from.y)
      expect(pts[0]!.y).toBeLessThanOrEqual(from.y + from.h)
      expect(pts[pts.length - 1]!.y).toBeGreaterThanOrEqual(to.y)
      expect(pts[pts.length - 1]!.y).toBeLessThanOrEqual(to.y + to.h)
    }

    // a folded part with the data open has links to most of the eighty tables: they go to the frame as one line, not as a weave
    const part = linesOf(g, ["group:endpoint:part5"])
    expect(part.length).toBeLessThanOrEqual(MAX_CARD_LINES)
    expect(part.find((l) => l.to === "group:table:data")!.members.length).toBeGreaterThan(MAX_CARD_LINES)
    const many = timed(() => routeAround(rects, containers, part, STREETS))
    expect(many.ms).toBeLessThan(150)
    expect(hard(checkGrid(nodes, r, part, many.value))).toEqual([])
  })

  it("lines drawn while nothing is looked at never run together: a line with no way of its own is left out", () => {
    const g = buildMapGraph(wire, items, initialExpanded(wire, items), { viaModules: true })
    const nodes = gridSpecOf(g)
    const r = layoutGrid(nodes, room(1143, 637))
    const { rects, containers } = absoluteRects(nodes, r)
    const built = bundleEdges(g).filter((l) => !l.planned).slice(0, 10)
    const routes = routeAround(rects, containers, built, { ...STREETS, apart: true })
    const drawn = built.filter((l) => routes.has(l.id))
    const issues = checkGrid(nodes, r, drawn, routes)
    expect(hard(issues)).toEqual([])
    expect(issues.foreignShared.filter((x) => !/>group:table:data with .*>group:table:data/.test(x))).toEqual([])
  })
})

describe("a schema of the owner's biggest project", () => {
  it("391 tables of four services stand as a clean grid of tiles in both panels, quickly", () => {
    // four service frames folded, one open with its parts, as the data view draws them
    const tile = (id: string): GridSpecNode => ({ id, w: 220, h: 46 })
    const parts = Array.from({ length: 30 }, (_, i) => tile(`unit:a/part${i}`))
    const tables = Array.from({ length: 98 }, (_, i) => tile(`table:a/t${i}`))
    const nodes: GridSpecNode[] = [{ id: "unit:a", w: 0, h: 0, children: [...parts.slice(0, 29), { id: "unit:a/part29", w: 0, h: 0, children: tables }] }, tile("unit:b"), tile("unit:c"), tile("unit:d"), ...Array.from({ length: 12 }, (_, i) => tile(`plan${i}`))]
    for (const [w, h] of PANELS) {
      const { ms, value: r } = timed(() => layoutGrid(nodes, room(w, h)))
      expect(ms).toBeLessThan(150)
      expect(hard(checkGrid(nodes, r))).toEqual([])
    }
  })

  it("a part of one table is no part, and a reference the scan reports as a link is a line", () => {
    const rows = [
      item("table:lp_projects", { name: "lp_projects", resource: "launchpad" }),
      item("table:lp_contributions", { name: "lp_contributions", resource: "launchpad" }),
      item("table:audit", { name: "audit", resource: "admin" }),
      item("table:users", { name: "users" }),
      item("link:table:lp_contributions>references>table:lp_projects", { kind: "link", details: { from: "table:lp_contributions", to: "table:lp_projects", relation: "references" } }),
    ]
    const model = buildErModel(rows)
    expect(model.edges.map((e) => `${e.from}>${e.to}`)).toEqual(["table:lp_contributions>table:lp_projects"])
    const groups = groupTables(model, rows)
    expect(groups.map((g) => `${g.id}:${g.tables.length}`)).toEqual(["part:launchpad:2", "rest:2"])
  })
})

describe("what a card is called", () => {
  it("a summary that is only a place in code is passed over for the name", () => {
    expect(plainTitle({ summary: "travel.py:1002", name: "Мои бронирования путешествий" }, "GET /api/travel/my-bookings")).toBe("Мои бронирования путешествий")
    expect(plainTitle({ summary: "Счётчики для мониторинга (app.py)", name: "x" }, "GET /metrics")).toBe("Счётчики для мониторинга (app.py)")
    expect(plainTitle({ summary: "", name: "GET /metrics" }, "GET /metrics")).toBe("GET /metrics")
    expect(plainTitle({ summary: "views.py:953", name: "POST /api/donate/internal" }, "POST /api/donate/internal")).toBe("POST /api/donate/internal")
  })

  it("on a large map an address with a single action is no part: pages, files and the rest fold into one tile each", () => {
    const rows = []
    for (let i = 0; i < 70; i++) rows.push(item(`endpoint:GET /api/wallet/${i}`, { method: "GET", path: `/api/wallet/${i}`, resource: "api/wallet", status: "live", inCode: true }))
    for (const page of ["aml", "terms", "privacy"]) rows.push(item(`endpoint:GET /${page}`, { method: "GET", path: `/${page}`, resource: page, status: "live", inCode: true }))
    rows.push(item("endpoint:GET /favicon.ico", { method: "GET", path: "/favicon.ico", resource: "favicon.ico", status: "live", inCode: true }))
    rows.push(item("endpoint:GET /robots.txt", { method: "GET", path: "/robots.txt", resource: "robots.txt", status: "live", inCode: true }))
    rows.push(item("endpoint:POST /api/ping", { method: "POST", path: "/api/ping", resource: "api/ping", status: "live", inCode: true }))
    rows.push(item("endpoint:POST /api/pong", { method: "POST", path: "/api/pong", resource: "api/pong", status: "live", inCode: true }))
    const g = buildMapGraph(null, rows, new Set())
    expect(g.nodes.map((n: DisplayNode) => `${n.id}:${n.group?.members.length ?? 1}`).sort()).toEqual(["group:endpoint:api/wallet:70", "group:endpoint:~files:2", "group:endpoint:~misc:2", "group:endpoint:~pages:3"])
  })
})

describe("the lines of what is looked at", () => {
  const nodes: DisplayNode[] = [
    { id: "unit:a", type: "unit", children: ["g1", "data"] },
    { id: "g1", type: "group", parent: "unit:a", children: ["e1", "e2"] },
    { id: "e1", type: "leaf", parent: "g1" },
    { id: "e2", type: "leaf", parent: "g1" },
    { id: "data", type: "group", parent: "unit:a", children: ["t1", "t2", "t3"] },
    { id: "t1", type: "leaf", parent: "data" },
    { id: "t2", type: "leaf", parent: "data" },
    { id: "t3", type: "leaf", parent: "data" },
    { id: "out", type: "group", collapsed: true },
  ]
  const edge = (from: string, to: string, planned = false) => ({ id: `${from}>${to}`, from, to, relations: ["reads" as const], count: 2, planned, likely: false })
  const edges = [edge("e1", "t1"), edge("e1", "t2"), edge("e1", "t3", true), edge("e2", "t1"), edge("e1", "out", true), edge("out", "e1", true)]

  it("bundles lift every link to the two neighbours under the container both ends sit in; a line is dashed only when all it stands for is planned", () => {
    const lines = bundleEdges({ nodes, edges })
    expect(lines.map((l) => `${l.id}:${l.count}:${l.planned ? "plan" : "built"}`).sort()).toEqual(["g1>data:8:built", "out>unit:a:2:plan", "unit:a>out:2:plan"])
  })

  it("few links of a card go to the very cards; too many go to the frames of the other ends, one line each with the count", () => {
    expect(linesOf({ nodes, edges }, ["e1"]).map((l) => l.id).sort()).toEqual(["e1>out", "e1>t1", "e1>t2", "e1>t3", "out>e1"])
    const lifted = linesOf({ nodes, edges }, ["e1"], 3)
    expect(lifted.map((l) => `${l.id}:${l.count}:${l.planned ? "plan" : "built"}`).sort()).toEqual(["e1>data:6:built", "e1>out:2:plan", "out>e1:2:plan"])
    // links between two members of what is looked at are not its links
    expect(linesOf({ nodes, edges }, ["g1"]).every((l) => l.from === "g1" || l.to === "g1")).toBe(true)
    expect(linesOf({ nodes, edges }, ["t3"]).map((l) => l.id)).toEqual(["e1>t3"])
  })
})

describe("the first view", () => {
  it("shows the whole drawing in the middle when it can be read, and its top left corner at the smallest readable scale when it cannot", () => {
    const whole = fitViewport({ x: 0, y: 0, w: 900, h: 1200 }, 454, 537)
    expect(whole.zoom).toBeCloseTo(Math.max(MIN_FIT_ZOOM, (537 - 32) / 1200), 3)
    expect(whole.x).toBeCloseTo(Math.max(16, (454 - 900 * whole.zoom) / 2), 3)
    const huge = fitViewport({ x: 0, y: 0, w: 9000, h: 4000 }, 454, 537)
    expect(huge).toEqual({ x: 16, y: 16, zoom: MIN_FIT_ZOOM })
    expect(fitViewport({ x: 0, y: 0, w: 300, h: 200 }, 1143, 637).zoom).toBe(1)
  })

  it("keeps clear of the strip of controls at the top", () => {
    const view = fitViewport({ x: 0, y: 0, w: 900, h: 1200 }, 454, 537, MIN_FIT_ZOOM, CONTROLS_STRIP)
    expect(view.zoom).toBeCloseTo(Math.max(MIN_FIT_ZOOM, (537 - CONTROLS_STRIP - 32) / 1200), 3)
    expect(view.y).toBeCloseTo(CONTROLS_STRIP + 16, 3)
    expect(fitViewport({ x: 0, y: 0, w: 9000, h: 4000 }, 454, 537, MIN_FIT_ZOOM, CONTROLS_STRIP)).toEqual({ x: 16, y: CONTROLS_STRIP + 16, zoom: MIN_FIT_ZOOM })
  })

  it("lines never pass through a card that stands between two others", () => {
    const tile = (id: string): GridSpecNode => ({ id, w: 210, h: 46 })
    const nodes = ["a", "b", "c", "d", "e", "f"].map(tile)
    const r = layoutGrid(nodes, { width: 300, height: 600 })
    const { rects, containers } = absoluteRects(nodes, r)
    const routes = routeAround(rects, containers, [{ id: "a>f", from: "a", to: "f" }], STREETS)
    const pts = routes.get("a>f")!
    for (let i = 1; i < pts.length; i++) for (const id of ["b", "c", "d", "e"]) expect(segmentHits(pts[i - 1]!, pts[i]!, rects.get(id)!)).toBe(false)
  })
})
