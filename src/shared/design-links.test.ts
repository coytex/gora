import { describe, expect, it } from "vitest"
import type { DesignScreen } from "./design"
import {
  buildDesignLinks, defaultResolver, emptyLinks, HOLE_KINDS, indexLinks, isFiltered, moveSelection, neighboursOf, NO_FILTER, resourceOfPath, sectionOfRoute,
  selectionOf, serverCardOf, visibleNodes, type DesignLinksInput, type LinksRequestIn, type LinksTableIn, type LinksTableLinkIn,
} from "./design-links"

const state = (id: string) => ({ id })
const screen = (slug: string, over: Partial<DesignScreen> = {}): DesignScreen => ({
  key: `screen:web/${slug}`, name: slug, route: `/${slug.replace(/\./g, "/")}`, purpose: "", regions: [], states: ["ready", "loading", "empty", "error", "edge"].map(state), data: [], actions: [], ...over,
})
const request = (method: string, path: string, over: Partial<LinksRequestIn> = {}): LinksRequestIn => ({
  key: `endpoint:${method} ${path.replace(/:[a-z]+/g, "{}")}`, method, path, inCode: true, inPlan: false, planState: null, ...over,
})
const table = (name: string, over: Partial<LinksTableIn> = {}): LinksTableIn => ({ key: `table:${name}`, name, inCode: true, inPlan: false, ...over })
const tl = (req: string, tbl: string, relation: "reads" | "writes", planned = false): LinksTableLinkIn => ({ request: req, table: `table:${tbl}`, relation, planned })

const shop = (): DesignLinksInput => {
  const list = request("GET", "/api/orders")
  const cancel = request("POST", "/api/orders/:id/cancel")
  const refund = request("POST", "/api/orders/:id/refund", { inCode: false, inPlan: true, planState: "proposed" })
  const health = request("GET", "/api/health")
  return {
    screens: [
      screen("orders.list", { name: "Orders", data: [{ id: "orders", reads: "endpoint:GET /api/orders" }], actions: [
        { id: "cancel", kind: "mutate", label: "Cancel", calls: "endpoint:POST /api/orders/:id/cancel", onSuccess: "ok", onError: "err" },
        { id: "refund", kind: "mutate", label: "Refund", calls: "endpoint:POST /api/orders/:id/refund", planned: true, onSuccess: "ok", onError: "err" },
        { id: "open", kind: "navigate", label: "Open", to: "screen:web/orders.detail" },
      ] }),
      screen("orders.detail", { name: "Order", data: [{ id: "order", reads: "endpoint:GET /api/orders" }, { id: "ghost", reads: "endpoint:GET /api/ghost", planned: true }] }),
      screen("settings", { name: "Settings", actions: [{ id: "theme", kind: "local", label: "Theme", localReason: "Only the look of this screen changes" }] }),
    ],
    requests: [list, cancel, refund, health],
    tables: [table("orders"), table("payments"), table("audit")],
    tableLinks: [tl(list.key, "orders", "reads"), tl(cancel.key, "orders", "writes"), tl(cancel.key, "audit", "writes"), tl(refund.key, "payments", "writes", true), tl(health.key, "audit", "reads")],
  }
}

describe("deriving the layer", () => {
  it("makes screen → request edges from data reads and calling actions, and says reads and calls", () => {
    const wire = buildDesignLinks(shop())
    const edge = (from: string, rel: string, to: string) => wire.edges.find((e) => e.id === `${from}>${rel}>${to}`)
    expect(edge("screen:web/orders.list", "reads", "endpoint:GET /api/orders")).toMatchObject({ planned: false, via: ["data:orders"] })
    expect(edge("screen:web/orders.list", "calls", "endpoint:POST /api/orders/{}/cancel")).toMatchObject({ planned: false, via: ["screen:web/orders.list@cancel"] })
    expect(edge("screen:web/orders.detail", "reads", "endpoint:GET /api/orders")).toBeDefined()
    // a navigation and a local action make no edge
    expect(wire.edges.filter((e) => e.from === "screen:web/settings")).toEqual([])
  })

  it("computes the table of a screen through its requests, never directly", () => {
    const wire = buildDesignLinks(shop())
    const idx = indexLinks(wire)
    expect(idx.screens.get("screen:web/orders.list")!.tables).toEqual(["table:audit", "table:orders", "table:payments"])
    expect(idx.screens.get("screen:web/orders.detail")!.tables).toEqual(["table:orders"])
    expect(idx.screens.get("screen:web/settings")!.tables).toEqual([])
    expect(idx.tables.get("table:orders")!.screens).toEqual(["screen:web/orders.detail", "screen:web/orders.list"])
    // there is no screen → table edge
    expect(wire.edges.some((e) => e.from.startsWith("screen:") && e.to.startsWith("table:"))).toBe(false)
    // a request that writes two tables keeps both edges
    expect(wire.edges.filter((e) => e.from === "endpoint:POST /api/orders/{}/cancel").map((e) => e.relation).sort()).toEqual(["writes", "writes"])
  })

  it("keeps a planned binding dotted and links it to the proposed card of the server plan", () => {
    const wire = buildDesignLinks(shop())
    const idx = indexLinks(wire)
    const refund = idx.requests.get("endpoint:POST /api/orders/{}/refund")!
    expect(wire.edges.find((e) => e.to === refund.key)).toMatchObject({ planned: true })
    expect(refund).toMatchObject({ known: true, inPlan: true, inCode: false, planState: "proposed", boundPlanned: true })
    expect(serverCardOf(idx, refund.key)).toBe(refund.key)
    // the planned binding to a request nobody proposed is a hole and has no card
    const ghost = idx.requests.get("endpoint:GET /api/ghost")!
    expect(ghost).toMatchObject({ known: false, serverKey: null })
    expect(serverCardOf(idx, ghost.key)).toBeNull()
    // a planned request → table link stays planned too
    expect(wire.edges.find((e) => e.to === "table:payments")).toMatchObject({ planned: true })
  })

  it("finds the holes of the shop and nothing else", () => {
    const wire = buildDesignLinks(shop())
    expect(wire.holes.map((h) => `${h.kind} ${h.subject}`)).toEqual([
      "request-unknown endpoint:GET /api/ghost",
      "request-unused endpoint:GET /api/health",
    ])
    expect(wire.counts.holes).toEqual({ "action-unbound": 0, "request-unused": 1, "request-unknown": 1, total: 2 })
    expect(wire.holes[0]).toMatchObject({ screens: ["screen:web/orders.detail"] })
  })

  it("finds an action that is bound to nothing: a changing action without a request, a navigation without a target, a local one without a reason", () => {
    const input = shop()
    input.screens = [
      ...input.screens,
      screen("broken", { actions: [
        { id: "pay", kind: "mutate", label: "Pay" } as never,
        { id: "go", kind: "navigate" } as never,
        { id: "stay", kind: "local", localReason: "todo" },
        { id: "fine", kind: "local", localReason: "A purely visual toggle of the sidebar" },
      ] }),
    ]
    const wire = buildDesignLinks(input)
    const holes = wire.holes.filter((h) => h.kind === "action-unbound")
    expect(holes.map((h) => h.action)).toEqual(["go", "pay", "stay"])
    expect(holes.every((h) => h.subject === "screen:web/broken" && h.screen === "screen:web/broken")).toBe(true)
    expect(wire.counts.actions).toBe(3 + 4 + 1)
    expect(wire.counts.boundActions).toBe(wire.counts.actions - 3)
    expect(wire.screens.find((s) => s.key === "screen:web/broken")!.actions.find((a) => a.id === "pay")).toMatchObject({ unbound: true, request: null })
  })

  it("does not judge requests when the server was never read, nor call a request unused when there are no screens", () => {
    const unread = buildDesignLinks({ ...shop(), requests: [], tables: [], tableLinks: [], serverRead: false })
    expect(unread.holes).toEqual([])
    expect(unread.serverRead).toBe(false)
    expect(unread.requests.every((r) => !r.known)).toBe(true)
    const noScreens = buildDesignLinks({ ...shop(), screens: [] })
    expect(noScreens.holes).toEqual([])
    expect(noScreens.requests.length).toBe(4)
  })

  it("resolves a design reference to the structure's request: the same address in one service, a prefix, and never a guess", () => {
    const requests = [
      request("GET", "/orders", { key: "endpoint:api/GET /orders" }),
      request("GET", "/orders", { key: "endpoint:admin/GET /orders" }),
      request("GET", "/v1/items", { key: "endpoint:GET /v1/items" }),
      request("GET", "/v1/users", { key: "endpoint:GET /v1/users" }),
      request("GET", "/v2/users", { key: "endpoint:GET /v2/users" }),
    ]
    const r = defaultResolver(requests)
    expect(r("endpoint:api/GET /orders")).toBe("endpoint:api/GET /orders")
    // two services serve it: ambiguous, so unmatched
    expect(r("endpoint:GET /orders")).toBeNull()
    // the code serves it under a prefix of the deployment
    expect(r("endpoint:GET /items")).toBe("endpoint:GET /v1/items")
    // two prefixes fit
    expect(r("endpoint:GET /users")).toBeNull()
    const wire = buildDesignLinks({ screens: [screen("a", { data: [{ id: "d", reads: "endpoint:GET /items" }, { id: "e", reads: "endpoint:GET /users" }] })], requests, tables: [], tableLinks: [] })
    expect(wire.screens[0]!.requests).toEqual(["endpoint:GET /users", "endpoint:GET /v1/items"])
    expect(wire.holes.map((h) => h.id)).toContain("hole:request-unknown:endpoint:GET /users")
  })

  it("orders screens and requests stably, by section and resource", () => {
    expect(sectionOfRoute("/orders/new")).toBe("orders")
    expect(sectionOfRoute("/")).toBe("")
    expect(sectionOfRoute("/:slug")).toBe("")
    expect(resourceOfPath("/api/v1/orders/{}/cancel")).toBe("orders")
    expect(resourceOfPath("/health")).toBe("health")
    expect(resourceOfPath("/{id}")).toBe("")
    const wire = buildDesignLinks(shop())
    expect(wire.screens.map((s) => s.key)).toEqual(["screen:web/orders.detail", "screen:web/orders.list", "screen:web/settings"])
    expect(wire.screens[0]!.section).toBe("orders")
    expect(wire.requests.map((r) => r.group)).toEqual(["ghost", "health", "orders", "orders", "orders"])
  })

  it("is empty for an empty input", () => {
    expect(buildDesignLinks({ screens: [], requests: [], tables: [], tableLinks: [] })).toEqual(emptyLinks())
  })

  it("creates a table that only a link names, and drops a link of a request nobody knows", () => {
    const input = shop()
    input.tableLinks = [...input.tableLinks, tl("endpoint:GET /api/orders", "reports", "reads")]
    const wire = buildDesignLinks(input)
    expect(wire.tables.find((t) => t.key === "table:reports")).toMatchObject({ name: "reports", requests: ["endpoint:GET /api/orders"] })
    input.tableLinks = [tl("endpoint:GET /nope", "orders", "reads")]
    expect(buildDesignLinks(input).edges.filter((e) => e.to === "table:orders")).toEqual([])
  })
})

describe("the code scan", () => {
  const scan = (bindings: { screen: string; endpoint: string; matched: number; unmatched?: number }[], drift: { status: string; subject: string }[] = []) => ({ present: true, bindings: bindings.map((b) => ({ unmatched: 0, ...b })), drift })

  it("adds what it knows and nothing else; an empty scan changes no hole", () => {
    const without = buildDesignLinks(shop())
    const empty = buildDesignLinks({ ...shop(), scan: { present: false, bindings: [], drift: [] } })
    expect(empty).toEqual(without)
    expect(without.scanPresent).toBe(false)
    expect(without.edges.every((e) => e.confirmed === undefined)).toBe(true)
    expect(without.requests.every((r) => r.codeCalls === null)).toBe(true)
    const withScan = buildDesignLinks({
      ...shop(),
      scan: scan(
        [{ screen: "screen:web/orders.list", endpoint: "endpoint:GET /api/orders", matched: 2 }, { screen: "screen:web/orders.list", endpoint: "endpoint:POST /api/orders/:id/cancel", matched: 0 }],
        [{ status: "binding-without-call", subject: "screen:web/orders.list@cancel" }, { status: "request-gone", subject: "endpoint:POST /api/orders/:id/refund" }],
      ),
    })
    expect(withScan.scanPresent).toBe(true)
    expect(withScan.holes).toEqual(without.holes)
    const idx = indexLinks(withScan)
    expect(withScan.edges.find((e) => e.id === "screen:web/orders.list>reads>endpoint:GET /api/orders")!.confirmed).toBe(true)
    expect(withScan.edges.find((e) => e.id === "screen:web/orders.list>calls>endpoint:POST /api/orders/{}/cancel")!.confirmed).toBe(false)
    expect(withScan.edges.find((e) => e.id === "screen:web/orders.detail>reads>endpoint:GET /api/orders")!.confirmed).toBeUndefined()
    expect(idx.requests.get("endpoint:GET /api/orders")!.codeCalls).toBe(2)
    expect(idx.requests.get("endpoint:POST /api/orders/{}/refund")!.drift).toEqual(["request-gone"])
    expect(idx.screens.get("screen:web/orders.list")!.drift).toEqual(["binding-without-call"])
  })

  it("ignores a binding of a screen the design does not have", () => {
    const wire = buildDesignLinks({ ...shop(), scan: scan([{ screen: "screen:web/nowhere", endpoint: "endpoint:GET /api/orders", matched: 5 }]) })
    expect(indexLinks(wire).requests.get("endpoint:GET /api/orders")!.codeCalls).toBe(0)
  })
})

describe("selecting a node", () => {
  const idx = indexLinks(buildDesignLinks(shop()))
  const ids = (edges: { id: string }[]) => edges.map((e) => e.id).sort()

  it("a screen draws its requests and the tables behind them", () => {
    const sel = selectionOf(idx, "screen:web/orders.list")!
    expect(sel.kind).toBe("screen")
    expect(ids(sel.edges)).toEqual([
      "endpoint:GET /api/orders>reads>table:orders",
      "endpoint:POST /api/orders/{}/cancel>writes>table:audit",
      "endpoint:POST /api/orders/{}/cancel>writes>table:orders",
      "endpoint:POST /api/orders/{}/refund>writes>table:payments",
      "screen:web/orders.list>calls>endpoint:POST /api/orders/{}/cancel",
      "screen:web/orders.list>calls>endpoint:POST /api/orders/{}/refund",
      "screen:web/orders.list>reads>endpoint:GET /api/orders",
    ])
    // the canvas lights the screen and the tables two steps away; the requests are the near ends of the lines
    expect([...sel.focus].sort()).toEqual(["screen:web/orders.list", "table:audit", "table:orders", "table:payments"])
  })

  it("a request draws its screens and its tables", () => {
    const sel = selectionOf(idx, "endpoint:GET /api/orders")!
    expect(ids(sel.edges)).toEqual([
      "endpoint:GET /api/orders>reads>table:orders",
      "screen:web/orders.detail>reads>endpoint:GET /api/orders",
      "screen:web/orders.list>reads>endpoint:GET /api/orders",
    ])
    expect(sel.focus).toEqual(["endpoint:GET /api/orders"])
  })

  it("a table draws its requests and the screens behind them", () => {
    const sel = selectionOf(idx, "table:orders")!
    expect(ids(sel.edges)).toEqual([
      "endpoint:GET /api/orders>reads>table:orders",
      "endpoint:POST /api/orders/{}/cancel>writes>table:orders",
      "screen:web/orders.detail>reads>endpoint:GET /api/orders",
      "screen:web/orders.list>calls>endpoint:POST /api/orders/{}/cancel",
      "screen:web/orders.list>reads>endpoint:GET /api/orders",
    ])
    expect([...sel.focus].sort()).toEqual(["screen:web/orders.detail", "screen:web/orders.list", "table:orders"])
  })

  it("draws nothing for a node that is not in the layer, and lists the neighbours of a node", () => {
    expect(selectionOf(idx, "screen:web/nope")).toBeNull()
    expect(selectionOf(idx, "token:color.accent")).toBeNull()
    expect(neighboursOf(idx, "endpoint:GET /api/orders")).toEqual({ screens: ["screen:web/orders.detail", "screen:web/orders.list"], requests: [], tables: ["table:orders"] })
    expect(neighboursOf(idx, "table:audit").requests).toEqual(["endpoint:GET /api/health", "endpoint:POST /api/orders/{}/cancel"])
    expect(selectionOf(idx, "screen:web/settings")).toMatchObject({ edges: [], focus: ["screen:web/settings"] })
  })
})

describe("filters and search", () => {
  const idx = indexLinks(buildDesignLinks(shop()))

  it("shows everything with no filter", () => {
    expect(isFiltered(NO_FILTER)).toBe(false)
    expect(visibleNodes(idx, NO_FILTER)).toBeNull()
  })

  it("keeps the nodes with the picked kind of hole, an unknown request with the screens that bind it", () => {
    expect([...visibleNodes(idx, { holes: "request-unknown", query: "" })!].sort()).toEqual(["endpoint:GET /api/ghost", "screen:web/orders.detail"])
    expect([...visibleNodes(idx, { holes: "request-unused", query: "" })!]).toEqual(["endpoint:GET /api/health"])
    expect([...visibleNodes(idx, { holes: "action-unbound", query: "" })!]).toEqual([])
    expect(visibleNodes(idx, { holes: "any", query: "" })!.size).toBe(3)
  })

  it("searches the names, routes, addresses, actions and tables, every word must match, and combines with the hole filter", () => {
    expect([...visibleNodes(idx, { holes: null, query: "cancel" })!].sort()).toEqual(["endpoint:POST /api/orders/{}/cancel", "screen:web/orders.list"])
    expect([...visibleNodes(idx, { holes: null, query: "post refund" })!]).toEqual(["endpoint:POST /api/orders/{}/refund"])
    expect([...visibleNodes(idx, { holes: null, query: "AUDIT" })!]).toEqual(["table:audit"])
    expect([...visibleNodes(idx, { holes: null, query: "/settings" })!]).toEqual(["screen:web/settings"])
    expect([...visibleNodes(idx, { holes: "request-unknown", query: "ghost" })!]).toEqual(["endpoint:GET /api/ghost"])
    expect(visibleNodes(idx, { holes: null, query: "zzz" })!.size).toBe(0)
    expect(isFiltered({ holes: null, query: "  " })).toBe(false)
  })

  it("has every kind of hole in the vocabulary", () => {
    expect(HOLE_KINDS).toEqual(["action-unbound", "request-unused", "request-unknown"])
  })
})

describe("keyboard", () => {
  const idx = indexLinks(buildDesignLinks(shop()))
  const cols = { screens: idx.wire.screens.map((s) => s.key), requests: idx.wire.requests.map((r) => r.key), tables: idx.wire.tables.map((t) => t.key) }

  it("walks a column with up and down and stops at its ends", () => {
    expect(moveSelection(idx, cols, "screen:web/orders.detail", "down")).toBe("screen:web/orders.list")
    expect(moveSelection(idx, cols, "screen:web/settings", "down")).toBe("screen:web/settings")
    expect(moveSelection(idx, cols, "screen:web/orders.detail", "up")).toBe("screen:web/orders.detail")
    expect(moveSelection(idx, cols, "screen:web/orders.list", "last")).toBe("screen:web/settings")
    expect(moveSelection(idx, cols, "screen:web/settings", "first")).toBe("screen:web/orders.detail")
  })

  it("goes right to the first neighbour in the next column and left to who asks", () => {
    expect(moveSelection(idx, cols, "screen:web/orders.list", "right")).toBe("endpoint:GET /api/orders")
    // a screen that asks nothing goes to the top of the next column
    expect(moveSelection(idx, cols, "screen:web/settings", "right")).toBe(cols.requests[0])
    expect(moveSelection(idx, cols, "endpoint:POST /api/orders/{}/cancel", "right")).toBe("table:audit")
    expect(moveSelection(idx, cols, "table:payments", "left")).toBe("endpoint:POST /api/orders/{}/refund")
    expect(moveSelection(idx, cols, "table:payments", "right")).toBe("table:payments")
    expect(moveSelection(idx, cols, "screen:web/orders.list", "left")).toBe("screen:web/orders.list")
  })

  it("starts at the top of the first column that has cards, and does nothing on an empty drawing", () => {
    expect(moveSelection(idx, cols, null, "down")).toBe(cols.screens[0])
    expect(moveSelection(idx, { screens: [], requests: ["endpoint:GET /a"], tables: [] }, null, "down")).toBe("endpoint:GET /a")
    expect(moveSelection(idx, { screens: [], requests: [], tables: [] }, null, "down")).toBeNull()
    expect(moveSelection(idx, cols, "screen:gone", "down")).toBe(cols.screens[0])
  })
})

describe("size budget", () => {
  /** 400 screens (the design's limit) and 600 requests, with the links of a busy product. */
  function big(): DesignLinksInput {
    const requests: LinksRequestIn[] = []
    for (let i = 0; i < 600; i++) requests.push(request(["GET", "POST", "PUT", "DELETE"][i % 4]!, `/api/res${i % 60}/item${i}`, { inCode: i % 7 !== 0, inPlan: i % 7 === 0, planState: i % 7 === 0 ? "proposed" : null }))
    const tables = Array.from({ length: 80 }, (_, i) => table(`t${i}`))
    const tableLinks: LinksTableLinkIn[] = []
    requests.forEach((r, i) => { tableLinks.push(tl(r.key, `t${i % 80}`, i % 4 === 0 ? "reads" : "writes")); if (i % 3 === 0) tableLinks.push(tl(r.key, `t${(i * 7) % 80}`, "reads")) })
    const screens: DesignScreen[] = []
    for (let i = 0; i < 400; i++) {
      const own = [0, 1, 2, 3, 4, 5].map((k) => requests[(i * 11 + k * 37) % 600]!)
      screens.push(screen(`sec${i % 25}.page${i}`, {
        data: own.slice(0, 3).map((r, k) => ({ id: `d${k}`, reads: r.key })),
        actions: own.slice(3).map((r, k) => ({ id: `a${k}`, kind: "mutate" as const, calls: r.key, onSuccess: "ok", onError: "err", ...(i % 50 === 0 && k === 0 ? { planned: true } : {}) })),
      }))
    }
    return { screens, requests, tables, tableLinks }
  }

  it("builds, indexes and selects 400 screens and 600 requests well inside a frame budget", () => {
    const input = big()
    const t0 = performance.now()
    const wire = buildDesignLinks(input)
    const built = performance.now() - t0
    const t1 = performance.now()
    const idx = indexLinks(wire)
    const sel = selectionOf(idx, wire.requests[0]!.key)
    const visible = visibleNodes(idx, { holes: "any", query: "item1" })
    const read = performance.now() - t1
    expect(wire.screens).toHaveLength(400)
    expect(wire.requests).toHaveLength(600)
    expect(wire.edges.length).toBeGreaterThan(2400)
    expect(sel!.edges.length).toBeGreaterThan(0)
    expect(visible).not.toBeNull()
    expect(wire.truncated).toBe(false)
    expect(built).toBeLessThan(500)
    expect(read).toBeLessThan(100)
  })
})
