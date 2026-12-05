import { describe, expect, it } from "vitest"
import { indexLinks, NO_FILTER, buildDesignLinks } from "../../../../../shared/design-links"
import { createTranslator } from "../../../../../shared/i18n"
import { catalogs } from "../../../../../shared/i18n/catalogs"
import { GRID_COL_GAP, layoutGrid, type GridSpecNode } from "../../canvas/grid"
import { sizeOfKind } from "../../canvas/kinds"
import { entriesOf, type CanvasModel } from "../../canvas/model"
import { bigInput, shopInput, shopWire } from "./links-fixtures"
import { bandOfKind, linksCanvas, saidLink, SMALL_LAYER } from "./links-canvas"

const translate = createTranslator(catalogs)
const tr = (key: string, vars?: Record<string, string | number>) => translate("ru", key, vars)
const idx = indexLinks(shopWire())
const none = new Map<string, boolean>()
const run = (over: Partial<Parameters<typeof linksCanvas>[1]> = {}, index = idx) => linksCanvas(index, { filter: NO_FILTER, selected: null, open: none, t: tr, ...over })
const leafIds = (m: CanvasModel) => m.nodes.map((n) => n.id).sort()
const edgeIds = (m: CanvasModel) => m.edges.map((e) => `${e.from}>${e.to}`).sort()

describe("the links layer as a canvas model", () => {
  it("is three columns: screens left, requests in the middle, tables right, tables as cylinders", () => {
    const { model } = run()
    const kinds = new Set(model.nodes.map((n) => n.kind))
    expect([...kinds].sort()).toEqual(["request", "screen-link", "table"])
    expect(bandOfKind("screen-link")).toBe(0)
    expect(bandOfKind("screen")).toBe(0)
    expect(bandOfKind("screen-group")).toBe(0)
    expect(bandOfKind("request")).toBe(1)
    expect(bandOfKind("request-group")).toBe(1)
    expect(bandOfKind("table")).toBe(2)
    // a busy-grid canvas whatever the size: nothing moves when a card is picked
    expect(model.large).toBe(true)
  })

  it("draws no line while nothing is picked", () => {
    const c = run()
    expect(c.model.edges).toEqual([])
    expect(c.focus).toBeNull()
    expect(c.selectedId).toBeNull()
  })

  it("draws a screen's requests and the tables behind them, and lights the screen and the tables", () => {
    const c = run({ selected: "screen:web/orders.list" })
    expect(edgeIds(c.model)).toEqual([
      "endpoint:GET /api/orders>table:orders",
      "endpoint:POST /api/orders/{}/cancel>table:audit_log",
      "endpoint:POST /api/orders/{}/cancel>table:orders",
      "endpoint:POST /api/orders/{}/refund>table:payments",
      "endpoint:POST /api/orders/{}/refund>table:refunds",
      "screen:web/orders.list>endpoint:GET /api/orders",
      "screen:web/orders.list>endpoint:POST /api/orders/{}/cancel",
      "screen:web/orders.list>endpoint:POST /api/orders/{}/refund",
    ])
    expect([...c.focus!].sort()).toEqual(["screen:web/orders.list", "table:audit_log", "table:orders", "table:payments", "table:refunds"])
    expect(c.selectedId).toBe("screen:web/orders.list")
  })

  it("labels every line «читает», «вызывает» or «пишет», and dots a planned binding", () => {
    const c = run({ selected: "screen:web/orders.list" })
    const by = (from: string, to: string) => c.model.edges.find((e) => e.from === from && e.to === to)!
    expect(by("screen:web/orders.list", "endpoint:GET /api/orders")).toMatchObject({ label: "читает", weak: false })
    expect(by("screen:web/orders.list", "endpoint:POST /api/orders/{}/cancel")).toMatchObject({ label: "вызывает", weak: false })
    expect(by("endpoint:POST /api/orders/{}/cancel", "table:orders")).toMatchObject({ label: "пишет", weak: false })
    // planned binding, and a link only the plan says
    expect(by("screen:web/orders.list", "endpoint:POST /api/orders/{}/refund").weak).toBe(true)
    expect(by("endpoint:POST /api/orders/{}/refund", "table:refunds").weak).toBe(true)
  })

  it("dots a binding to a request that is nowhere, but not when the server was never read", () => {
    const c = run({ selected: "screen:web/billing" })
    expect(c.model.edges.find((e) => e.to === "endpoint:GET /api/reports")!.weak).toBe(true)
    const unread = indexLinks(buildDesignLinks({ ...shopInput(), requests: [], tables: [], tableLinks: [], serverRead: false }))
    const u = run({ selected: "screen:web/orders.list" }, unread)
    expect(u.model.edges.every((e) => !e.weak || e.label === "читает" || e.label === "вызывает")).toBe(true)
    expect(u.model.edges.find((e) => e.to === "endpoint:POST /api/orders/{}/cancel")!.weak).toBe(false)
  })

  it("a request lights its screens and tables, a table its requests and the screens behind them", () => {
    const r = run({ selected: "endpoint:GET /api/orders" })
    expect(edgeIds(r.model).filter((e) => e.startsWith("screen:"))).toEqual(["screen:web/customers.detail>endpoint:GET /api/orders", "screen:web/orders.list>endpoint:GET /api/orders"])
    expect(r.focus).toEqual(["endpoint:GET /api/orders"])
    const x = run({ selected: "table:payments" })
    expect(x.focus).toContain("screen:web/orders.detail")
    expect(x.focus).toContain("table:payments")
    expect(edgeIds(x.model)).toContain("screen:web/orders.detail>endpoint:POST /api/payments")
  })

  it("puts the screens of a route section and the requests of a resource in one frame, and a lone card in none", () => {
    const { model } = run()
    const titles = (model.groups ?? []).map((g) => g.title)
    expect(titles).toContain("/orders")
    expect(titles).toContain("/customers")
    expect(titles).toContain("orders")
    expect(titles).toContain("products")
    // /login is the only screen of its section: no frame
    expect(model.nodes.find((n) => n.id === "screen:web/login")!.group).toBeUndefined()
    expect(model.nodes.find((n) => n.id === "screen:web/orders.list")!.group).toMatch(/^group:screens:/)
    expect(model.groups!.find((g) => g.title === "/orders")!.countLabel).toBe("3 экрана")
  })

  it("says on a card what it is: the count of what it is tied to, a proposed or missing request, and marks a hole", () => {
    const { model } = run()
    const node = (id: string) => model.nodes.find((n) => n.id === id)!
    expect(node("screen:web/orders.list")).toMatchObject({ subtitle: "/orders/list · 3 запроса", status: "ok" })
    expect(node("endpoint:POST /api/orders/{}/refund")).toMatchObject({ subtitle: "предложен в плане · 1 экран", status: "planned" })
    expect(node("endpoint:GET /api/invoices")).toMatchObject({ subtitle: "в плане, кода нет · 1 экран", status: "planned" })
    expect(node("endpoint:GET /api/reports")).toMatchObject({ subtitle: "нет в плане и коде · 1 экран", status: "attention" })
    // an unused request and a screen with an unbound action are marked
    expect(node("endpoint:GET /api/health").status).toBe("attention")
    expect(node("screen:web/orders.new").status).toBe("attention")
    expect(node("table:orders")).toMatchObject({ kind: "table", status: "ok", subtitle: "таблица · 5 запросов" })
  })

  it("filters the holes down to the nodes that have them, with every frame open", () => {
    const c = run({ filter: { holes: "request-unknown", query: "" } })
    expect(leafIds(c.model)).toEqual(["endpoint:GET /api/reports", "screen:web/billing"])
    expect(c.shown).toEqual({ screens: 1, requests: 1, tables: 0 })
    const any = run({ filter: { holes: "any", query: "" } })
    expect(any.shown.screens + any.shown.requests).toBeGreaterThan(3)
  })

  it("searches, and draws a picked card's lines only to cards that are still shown", () => {
    const c = run({ filter: { holes: null, query: "cancel" }, selected: "screen:web/orders.list" })
    expect(c.columns.requests).toEqual(["endpoint:POST /api/orders/{}/cancel"])
    expect(c.model.edges.every((e) => c.columns.requests.includes(e.to) || c.columns.requests.includes(e.from) || e.from.startsWith("table") || e.to.startsWith("table"))).toBe(true)
    expect(c.model.edges.some((e) => e.to === "endpoint:GET /api/orders")).toBe(false)
    // a picked card that the search hides draws nothing
    const hidden = run({ filter: { holes: null, query: "settings" }, selected: "screen:web/orders.list" })
    expect(hidden.model.edges).toEqual([])
    expect(hidden.focus).toBeNull()
    expect(hidden.selectedId).toBeNull()
  })

  it("lets the owner fold a frame: its members go, the lines of its members run to the frame", () => {
    const frame = (run().model.groups ?? []).find((g) => g.title === "orders")!
    const c = run({ selected: "screen:web/orders.list", open: new Map([[frame.id, false]]) })
    expect(c.model.groups!.find((g) => g.id === frame.id)!.collapsed).toBe(true)
    expect(c.model.nodes.some((n) => n.group === frame.id)).toBe(false)
    expect(c.model.edges.some((e) => e.to === frame.id)).toBe(true)
    // the frame stands for its members when the canvas lights the far ends
    const screens = (run().model.groups ?? []).find((g) => g.title === "/orders")!
    const table = run({ selected: "table:orders", open: new Map([[screens.id, false]]) })
    expect(table.focus).toContain(screens.id)
    expect(table.focus).not.toContain("screen:web/orders.list")
    expect(table.model.edges.some((e) => e.from === screens.id)).toBe(true)
    expect(c.openIds.has(frame.id)).toBe(false)
  })

  it("says a line in words: its kind, how many it stands for, or just how many when they differ", () => {
    expect(saidLink({ relations: ["reads"], count: 1 }, tr)).toBe("читает")
    expect(saidLink({ relations: ["calls"], count: 3 }, tr)).toBe("вызывает · 3")
    expect(saidLink({ relations: ["reads", "calls"], count: 2 }, tr)).toBe("2 связи")
  })
})

describe("a big layer", () => {
  const bigIndex = indexLinks(buildDesignLinks(bigInput()))

  it("starts folded: frames hold the cards, and the drawing stays small", () => {
    const c = run({}, bigIndex)
    expect(c.shown).toEqual({ screens: 400, requests: 600, tables: 80 })
    expect(c.shown.screens + c.shown.requests + c.shown.tables).toBeGreaterThan(SMALL_LAYER)
    expect(c.openIds.size).toBe(0)
    // 25 sections, 60 resources, the tables: not a thousand cards
    expect(c.drawn).toBeLessThan(200)
    expect(entriesOf(c.model).length).toBe(c.drawn)
  })

  it("opens the frame of the picked card and lines up its neighbours to the frames they stand in", () => {
    const key = bigIndex.wire.screens[3]!.key
    const c = run({ selected: key }, bigIndex)
    expect(c.openIds.size).toBe(1)
    expect(c.selectedId).toBe(key)
    expect(c.model.edges.length).toBeGreaterThan(0)
    expect(c.model.edges.length).toBeLessThan(60)
  })

  it("lays out folded and fully open drawings inside the layout budget", () => {
    const spec = (m: CanvasModel): GridSpecNode[] => {
      const members = new Map<string, string[]>()
      for (const e of entriesOf(m)) {
        const parent = e.type === "node" ? e.node.group : e.group.parent
        if (parent) members.set(parent, [...(members.get(parent) ?? []), e.type === "node" ? e.node.id : e.group.id])
      }
      const one = (e: ReturnType<typeof entriesOf>[number]): GridSpecNode => {
        const id = e.type === "node" ? e.node.id : e.group.id
        const kind = e.type === "node" ? e.node.kind : (e.group.kind ?? "")
        const kids = e.type === "group" && !e.group.collapsed ? (members.get(id) ?? []) : []
        const byId = new Map(entriesOf(m).map((x) => [x.type === "node" ? x.node.id : x.group.id, x]))
        return { id, ...sizeOfKind(kind), band: bandOfKind(kind), children: kids.length ? kids.map((k) => one(byId.get(k)!)) : undefined }
      }
      return entriesOf(m).filter((e) => (e.type === "node" ? e.node.group : e.group.parent) === undefined).map(one)
    }
    const room = { width: 1200, height: 760 }
    const folded = run({}, bigIndex)
    let started = performance.now()
    const laidFolded = layoutGrid(spec(folded.model), room)
    const foldedMs = performance.now() - started
    expect(laidFolded.nodes.size).toBe(folded.drawn)
    expect(foldedMs).toBeLessThan(250)
    // everything open: a thousand cards in ~85 frames; one frame's work, not a freeze
    const open = new Map<string, boolean>()
    for (const g of folded.model.groups ?? []) open.set(g.id, true)
    const all = run({ open }, bigIndex)
    expect(all.drawn).toBeGreaterThan(1000)
    started = performance.now()
    const laidAll = layoutGrid(spec(all.model), room)
    const allMs = performance.now() - started
    expect(laidAll.nodes.size).toBe(all.drawn)
    expect(allMs).toBeLessThan(2500)
    expect(GRID_COL_GAP).toBeGreaterThan(0)
  })

  it("builds the model of a big layer, with a pick, inside a frame budget", () => {
    const key = bigIndex.wire.requests[10]!.key
    const started = performance.now()
    const c = run({ selected: key, filter: { holes: null, query: "item1" } }, bigIndex)
    expect(performance.now() - started).toBeLessThan(150)
    expect(c.shown.requests).toBeGreaterThan(0)
  })
})
