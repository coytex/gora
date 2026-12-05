import { describe, expect, it } from "vitest"
import { parseDesignFile, serializeDesignFile, deriveLinks, type DesignScreen } from "../design"
import { buildDesignLinks } from "../design-links"
import { loadFixtures } from "./__tests__/fixtures"
import { parseBoard, serializeBoard } from "./format"
import type { Board, CanvasDocument, CanvasNode } from "./model"
import {
  type LinkRef,
  applyBindOp, applyLinkOp, arrowOf, bindOf, checkLinks, interactionOf, journeysOfFlows, labelOfNode, overviewArrows, projectScreen, readBinds, readLinks, resolveTarget, setBind, setLink, suggestBinds, validateSpec,
  type ArrowGeometry,
} from "./links"

const fx = () => loadFixtures().doc

/** Two screens of an app: Login (phone, with two fields and a button) and Orders (a list of three cards). */
function appDoc(): CanvasDocument {
  const node = (id: string, p: string | undefined, type: CanvasNode["type"], name: string, extra: Partial<CanvasNode> = {}): CanvasNode => ({ id, type, name, ...(p ? { p } : {}), x: 0, y: 0, w: 100, h: 40, ...extra }) as CanvasNode
  const login: Board = {
    header: { id: "L", name: "Вход", page: "p", x: 0, y: 0, screen: "screen:web/login", dev: "m390" },
    nodes: [
      node("L", undefined, "FRAME", "Вход", { w: 390, h: 844 }),
      node("L-email", "L", "FRAME", "Email", { x: 20, y: 200, w: 350, h: 48, strokes: [{ type: "SOLID", color: "#cccccc" }], strokeWeight: 1 }),
      node("L-email-t", "L-email", "TEXT", "t", { characters: "Email" }),
      node("L-pass", "L", "FRAME", "Пароль", { x: 20, y: 260, w: 350, h: 48, strokes: [{ type: "SOLID", color: "#cccccc" }], strokeWeight: 1 }),
      node("L-pass-t", "L-pass", "TEXT", "t", { characters: "Пароль" }),
      node("L-btn", "L", "FRAME", "Button", { x: 20, y: 330, w: 350, h: 48, fills: [{ type: "SOLID", color: "#0a4dff" }] }),
      node("L-btn-t", "L-btn", "TEXT", "t", { characters: "Войти" }),
    ],
  }
  const card = (i: number): CanvasNode[] => [node(`O-c${i}`, "O-list", "FRAME", "Card", { y: i * 90, w: 350, h: 80 }), node(`O-c${i}-t`, `O-c${i}`, "TEXT", "title", { characters: `Заказ ${i}` })]
  const orders: Board = {
    header: { id: "O", name: "Заказы", page: "p", x: 500, y: 0, screen: "screen:web/orders", dev: "m390" },
    nodes: [node("O", undefined, "FRAME", "Заказы", { w: 390, h: 844 }), node("O-list", "O", "FRAME", "Orders", { y: 100, w: 350, h: 300 }), ...[0, 1, 2].flatMap(card), node("O-back", "O", "FRAME", "Назад", { y: 20 })],
  }
  const empty: Board = { header: { id: "E", name: "Пусто", page: "p", x: 1000, y: 0, dev: "m390" }, nodes: [node("E", undefined, "FRAME", "Пусто", { w: 390, h: 844 })] }
  return { index: { v: 2, pages: [{ id: "p", name: "Экраны", dir: "p", flowStartingPoints: [{ nodeId: "L", name: "Вход в магазин" }] }] }, boards: [login, orders, empty], variables: { collections: [] }, components: {}, styles: {} }
}
const screenOf = (key: string): DesignScreen => ({ key, route: key.endsWith("login") ? "/login" : "/orders", purpose: "", regions: [], states: [], data: [], actions: [] }) as unknown as DesignScreen

describe("reading the prototype", () => {
  it("reads the fixture's interactions as links", () => {
    const links = readLinks(fx())
    expect(links.map((l) => `${l.node}:${l.on}:${l.do}:${l.toBoard ?? "-"}`)).toEqual(["1:2:click:go:2:1", "2:3:click:go:3:1", "2:5:click:back:-", "2:5:hover:url:-"])
    expect(links[0]).toMatchObject({ tr: "DISSOLVE", trMs: 300, dangling: false })
    expect(links[3]!.url).toBe("https://example.com/help")
  })
  it("marks a transition to nothing as dangling, and back/url as not dangling", () => {
    const doc = fx()
    const b = doc.boards[0]!
    const bad = { ...b, nodes: b.nodes.map((n) => (n.id === "1:3" ? { ...n, interactions: [{ trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: "9:9", navigation: "NAVIGATE" }] }] } : n)) }
    const links = readLinks({ boards: [bad, ...doc.boards.slice(1)] })
    expect(links.find((l) => l.node === "1:3")).toMatchObject({ dangling: true, toBoard: null })
    expect(links.filter((l) => l.dangling)).toHaveLength(1)
  })
  it("resolves a target by board id, node id, screen key or name", () => {
    const doc = appDoc()
    expect(resolveTarget(doc, "O")).toEqual({ board: "O", node: "O" })
    expect(resolveTarget(doc, "O-c1")).toEqual({ board: "O", node: "O-c1" })
    expect(resolveTarget(doc, "screen:web/login")?.board).toBe("L")
    expect(resolveTarget(doc, "заказы")?.board).toBe("O")
    expect(resolveTarget(doc, "nope")).toBeNull()
  })
})

describe("editing links", () => {
  it("adds, changes and removes a link; the Figma shape stays what the importer reads", () => {
    let doc = appDoc()
    const added = applyLinkOp(doc, { op: "add", node: "L-btn", spec: { on: "click", do: "go", to: "screen:web/orders", tr: "SMART_ANIMATE", trMs: 200 } })
    if (!added.ok) throw new Error(added.error)
    doc = added.doc
    expect(added.changed).toEqual(["L"])
    expect(added.link).toMatchObject({ id: "L-btn#0", do: "go", toBoard: "O", tr: "SMART_ANIMATE" })
    expect(doc.boards[0]!.nodes.find((n) => n.id === "L-btn")!.interactions).toEqual([{ trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: "O", navigation: "NAVIGATE", transition: { type: "SMART_ANIMATE", duration: 200 } }] }])
    // the old projection (prototype.ts) agrees
    const set = applyLinkOp(doc, { op: "set", link: "L-btn#0", spec: { do: "overlay", on: "hover" } })
    if (!set.ok) throw new Error(set.error)
    expect(set.link).toMatchObject({ on: "hover", do: "overlay", toBoard: "O" })
    const second = applyLinkOp(set.doc, { op: "add", node: "L-btn", spec: { on: "after", do: "back", ms: 2500 } })
    if (!second.ok) throw new Error(second.error)
    expect(readLinks(second.doc).filter((l) => l.node === "L-btn").map((l) => [l.on, l.do, l.ms])).toEqual([["hover", "overlay", undefined], ["after", "back", 2500]])
    const removed = applyLinkOp(second.doc, { op: "remove", link: "L-btn#0" })
    if (!removed.ok) throw new Error(removed.error)
    expect(readLinks(removed.doc).map((l) => l.do)).toEqual(["back"])
    const cleared = applyLinkOp(removed.doc, { op: "clear", node: "L-btn" })
    expect(cleared.ok && readLinks(cleared.doc)).toEqual([])
  })
  it("refuses what cannot work, without touching the document", () => {
    const doc = appDoc()
    expect(applyLinkOp(doc, { op: "add", node: "L-btn", spec: { on: "click", do: "go", to: "nowhere" } })).toMatchObject({ ok: false })
    expect(applyLinkOp(doc, { op: "add", node: "nope", spec: { on: "click", do: "back" } })).toMatchObject({ ok: false, error: "No node nope" })
    expect(applyLinkOp(doc, { op: "add", node: "L-btn", spec: { on: "click", do: "url", url: "javascript:alert(1)" } })).toMatchObject({ ok: false })
    expect(validateSpec(doc, { on: "tap" as never, do: "go", to: "O" })).toMatch(/on must be/)
    expect(validateSpec(doc, { on: "click", do: "go", to: "O", tr: "WOBBLE" })).toMatch(/tr must be/)
    expect(applyLinkOp(doc, { op: "set", link: "L-btn#3", spec: {} })).toMatchObject({ ok: false })
    expect(setLink(doc, "L", "L-btn", { on: "click", do: "go", to: "zzz" })).toBe(doc.boards[0])
  })
  it("keeps a link through a save and load of the board", () => {
    const r = applyLinkOp(appDoc(), { op: "add", node: "L-btn", spec: { on: "key", do: "close", key: "Escape" } })
    if (!r.ok) throw new Error(r.error)
    const again = parseBoard(serializeBoard(r.doc.boards[0]!)).board!
    expect(readLinks({ boards: [again] })[0]).toMatchObject({ on: "key", do: "close", key: "Escape" })
    expect(interactionOf({ on: "after", do: "go", to: "O", ms: 1500 }).trigger).toEqual({ type: "AFTER_TIMEOUT", timeout: 1.5 })
  })
})

describe("overview arrows", () => {
  const geo = (doc: CanvasDocument): ArrowGeometry => ({
    board: (id) => { const b = doc.boards.find((x) => x.header.id === id); return b ? { x: b.header.x, y: b.header.y, w: b.nodes[0]!.w ?? 0, h: b.nodes[0]!.h ?? 0 } : null },
    node: (id, node) => { const b = doc.boards.find((x) => x.header.id === id)!; const n = b.nodes.find((x) => x.id === node); return n ? { x: b.header.x + (n.x ?? 0), y: b.header.y + (n.y ?? 0), w: n.w ?? 0, h: n.h ?? 0 } : null },
  })
  it("draws from the element to the facing edge of the target board, only for links that have a target board", () => {
    let doc = appDoc()
    for (const spec of [{ node: "L-btn", s: { on: "click", do: "go", to: "O" } }, { node: "O-back", s: { on: "click", do: "back" } }, { node: "O-c0", s: { on: "click", do: "scroll", to: "O-c2" } }]) {
      const r = applyLinkOp(doc, { op: "add", node: spec.node, spec: spec.s as never }); if (!r.ok) throw new Error(r.error); doc = r.doc
    }
    const arrows = overviewArrows(readLinks(doc), geo(doc))
    expect(arrows).toHaveLength(1)
    const a = arrows[0]!
    expect(a.a).toEqual({ x: 370, y: 354 })
    expect(a.b.x).toBe(500)
    expect(a.b.y).toBeGreaterThanOrEqual(24)
    expect(a.path).toMatch(/^M 370 354 C /)
    expect(a.mid.x).toBeGreaterThan(a.a.x)
    expect(a.mid.x).toBeLessThan(a.b.x)
  })
  it("goes from the left edge when the target is to the left, and over the top when boards are stacked", () => {
    let doc = appDoc()
    const r = applyLinkOp(doc, { op: "add", node: "O-back", spec: { on: "click", do: "go", to: "L" } }); if (!r.ok) throw new Error(r.error); doc = r.doc
    const left = arrowOf(readLinks(doc)[0]!, geo(doc))!
    expect(left.a.x).toBe(500)
    expect(left.b.x).toBe(390)
    const stacked = { ...doc, boards: doc.boards.map((b) => (b.header.id === "L" ? { ...b, header: { ...b.header, x: 500, y: 900 } } : b)) }
    const down = arrowOf(readLinks(stacked)[0]!, geo(stacked))!
    expect(down.b.y).toBe(900)
    expect(down.a.y).toBe(60)
  })
})

describe("binding", () => {
  it("sets a list, canonicalises the endpoint, names the data read, and clears", () => {
    let doc = appDoc()
    const r = applyBindOp(doc, { op: "set", node: "O-list", bind: { kind: "list", endpoint: "GET /api/orders", item: "O-c0" } })
    if (!r.ok) throw new Error(r.error)
    doc = r.doc
    const bind = bindOf(doc.boards[1]!.nodes.find((n) => n.id === "O-list")!)!
    expect(bind).toMatchObject({ kind: "list", endpoint: "endpoint:GET /api/orders", data: "orders" })
    expect(readBinds(doc)).toHaveLength(1)
    const off = applyBindOp(doc, { op: "clear", node: "O-list" })
    expect(off.ok && readBinds(off.doc)).toEqual([])
  })
  it("refuses a request that is not METHOD /path, and an invalid bind", () => {
    const doc = appDoc()
    expect(applyBindOp(doc, { op: "set", node: "O-list", bind: { kind: "list", endpoint: "orders please" } })).toMatchObject({ ok: false })
    expect(applyBindOp(doc, { op: "set", node: "O-list", bind: { kind: "nonsense" } as never })).toMatchObject({ ok: false })
    expect(setBind(doc.boards[1]!, "O-list", { kind: "call", endpoint: "bad" })).toBe(doc.boards[1])
  })
  it("reads an old string value as a call and survives a save and load", () => {
    const doc = appDoc()
    const board = { ...doc.boards[0]!, nodes: doc.boards[0]!.nodes.map((n) => (n.id === "L-btn" ? { ...n, gora: { bind: "POST /api/session" } } : n)) }
    expect(bindOf(board.nodes.find((n) => n.id === "L-btn")!)).toEqual({ kind: "call", endpoint: "endpoint:POST /api/session", on: "click" })
    const set = setBind(board, "L-btn", { kind: "call", endpoint: "POST /api/session", on: "click", by: "owner" })
    const again = parseBoard(serializeBoard(set)).board!
    expect(bindOf(again.nodes.find((n) => n.id === "L-btn")!)).toMatchObject({ kind: "call", by: "owner" })
  })
  it("suggests, and changes nothing", () => {
    const doc = appDoc()
    const before = JSON.stringify(doc)
    const s = suggestBinds(doc, { endpoints: ["endpoint:GET /api/orders", "endpoint:POST /api/session"] })
    expect(JSON.stringify(doc)).toBe(before)
    const by = (id: string) => s.find((x) => x.node === id)
    expect(by("O-list")!.bind).toMatchObject({ kind: "list", by: "suggest" })
    expect(by("L-email")!.bind).toMatchObject({ kind: "field", field: "email" })
    expect(by("L-pass")!.bind).toMatchObject({ kind: "field", field: "password" })
    expect(by("L-btn")!.bind).toMatchObject({ kind: "call", on: "click" })
    expect(s.every((x) => x.reason.length > 0)).toBe(true)
    // a request the structure lacks is proposed as planned
    expect(by("O-list")!.bind.planned).toBeUndefined()
    expect(by("O-list")!.bind.endpoint).toBe("endpoint:GET /api/orders")
    const planned = suggestBinds(doc, { endpoints: ["endpoint:POST /api/session"] }).find((x) => x.node === "O-list")!
    expect(planned.bind).toMatchObject({ endpoint: "endpoint:GET /api/orders", planned: true })
    // applying one marks its author
    const applied = applyBindOp(doc, { op: "apply", node: "L-email", suggestion: by("L-email")!, by: "agent" })
    expect(applied.ok && readBinds(applied.doc)[0]!.bind.by).toBe("agent")
    // an already bound node is not proposed again
    expect(suggestBinds(applied.ok ? applied.doc : doc).some((x) => x.node === "L-email")).toBe(false)
  })
})

describe("checks", () => {
  it("finds the dangling transition, the unlinked board, the unknown request, the list without template or states, the field without form", () => {
    let doc = appDoc()
    const steps: Array<() => void> = [
      () => { const r = applyLinkOp(doc, { op: "add", node: "L-btn", spec: { on: "click", do: "go", to: "E" } }); if (r.ok) doc = r.doc },
      () => { doc = { ...doc, boards: doc.boards.map((b) => (b.header.id === "O" ? { ...b, nodes: b.nodes.map((n) => (n.id === "O-back" ? { ...n, interactions: [{ trigger: { type: "ON_CLICK" }, actions: [{ type: "NODE", destinationId: "gone", navigation: "NAVIGATE" }] }] } : n)) } : b)) } },
      () => { const r = applyBindOp(doc, { op: "set", node: "O-list", bind: { kind: "list", endpoint: "GET /api/missing" } }); if (r.ok) doc = r.doc },
      () => { const r = applyBindOp(doc, { op: "set", node: "L-email", bind: { kind: "field", field: "email" } }); if (r.ok) doc = r.doc },
      () => { const r = applyBindOp(doc, { op: "set", node: "E", bind: { kind: "list", endpoint: "GET /api/orders" } }); if (r.ok) doc = r.doc },
    ]
    steps.forEach((s) => s())
    const ids = checkLinks(doc, { endpoints: new Set(["endpoint:GET /api/orders"]) }).map((f) => `${f.id}@${f.node}`).sort()
    expect(ids).toEqual(["bind.field-no-form@L-email", "bind.list-no-template@E", "bind.read-no-states@E", "bind.read-no-states@O-list", "bind.unknown-endpoint@O-list", "links.board-unlinked@L-btn", "links.dangling@O-back"])
    // with no server to judge by nothing is unknown; a planned bind is never unknown
    expect(checkLinks(doc, { endpoints: null }).some((f) => f.id === "bind.unknown-endpoint")).toBe(false)
  })
  it("is quiet on a bound, consistent screen", () => {
    let doc = appDoc()
    for (const op of [
      { op: "set", node: "O-list", bind: { kind: "list", endpoint: "GET /api/orders", states: { empty: "E" } } },
      { op: "set", node: "L-btn", bind: { kind: "call", endpoint: "POST /api/session" } },
      { op: "set", node: "L-email", bind: { kind: "field", field: "email" } },
    ] as const) { const r = applyBindOp(doc, op as never); if (r.ok) doc = r.doc }
    expect(checkLinks(doc, { endpoints: new Set(["endpoint:GET /api/orders", "endpoint:POST /api/session"]) })).toEqual([])
  })
})

describe("projection onto the screen files", () => {
  const prepared = (): CanvasDocument => {
    let doc = appDoc()
    const ops = [
      { op: "add", node: "L-btn", spec: { on: "click", do: "go", to: "O" } },
      { op: "add", node: "O-back", spec: { on: "click", do: "go", to: "L" } },
      { op: "add", node: "O-c0", spec: { on: "click", do: "overlay", to: "E" } },
      { op: "add", node: "O-c1", spec: { on: "click", do: "back" } },
    ]
    for (const op of ops) { const r = applyLinkOp(doc, op as never); if (!r.ok) throw new Error(r.error); doc = r.doc }
    for (const op of [
      { op: "set", node: "O-list", bind: { kind: "list", endpoint: "GET /api/orders", planned: true, states: { empty: "E" } } },
      { op: "set", node: "L-btn", bind: { kind: "call", endpoint: "POST /api/session", on: "click" } },
    ]) { const r = applyBindOp(doc, op as never); if (!r.ok) throw new Error(r.error); doc = r.doc }
    return doc
  }
  it("writes transitions to linked screens as navigate actions, binds as data and mutate actions, states from frames", () => {
    const doc = prepared()
    const login = projectScreen(screenOf("screen:web/login"), doc)
    expect(login.changed).toBe(true)
    expect(login.screen.actions.map((a) => [a.id, a.kind, (a as { to?: string }).to ?? a.calls, (a as { mode?: string }).mode])).toEqual([["cv-l-btn", "navigate", "screen:web/orders", "push"], ["cv-l-btn-2", "mutate", "endpoint:POST /api/session", undefined]])
    expect(login.screen.actions[0]).toMatchObject({ label: "Войти", el: "L-btn", trigger: "click" })
    const orders = projectScreen(screenOf("screen:web/orders"), doc)
    expect(orders.screen.actions.map((a) => a.id)).toEqual(["cv-o-back"])
    expect(orders.screen.data).toEqual([{ id: "orders", reads: "endpoint:GET /api/orders", planned: true, by: "canvas" }])
    expect(orders.screen.states.map((s) => s.id)).toEqual(["empty"])
    // the overlay to a board with no screen, back and scroll stay on the canvas
    expect(orders.screen.actions.some((a) => (a as { el?: string }).el === "O-c0")).toBe(false)
  })
  it("produces files the design layer accepts, and deriveLinks sees the navigation and the request", () => {
    const doc = prepared()
    const login = projectScreen(screenOf("screen:web/login"), doc).screen
    const orders = projectScreen(screenOf("screen:web/orders"), doc).screen
    const ok = serializeDesignFile("screen", login)
    if (!ok.ok) throw new Error(JSON.stringify(ok.issues))
    expect(parseDesignFile("screen", ok.text).ok).toBe(true)
    const again = serializeDesignFile("screen", orders)
    expect(again.ok).toBe(true)
    const links = deriveLinks({ screens: [login, orders], components: [], journeys: [], brand: null } as never)
    expect(links.some((l) => l.relation === "navigates" && l.from === "screen:web/login" && l.to === "screen:web/orders")).toBe(true)
    expect(links.some((l) => l.relation === "calls" && l.to === "endpoint:POST /api/session")).toBe(true)
    expect(links.some((l) => l.relation === "reads" && l.to === "endpoint:GET /api/orders")).toBe(true)
    // «Связи»: the planned read shows as bound as planned
    const wire = buildDesignLinks({ screens: [login, orders], requests: [], tables: [], tableLinks: [], resolve: () => null, serverRead: false, scan: { present: false, bindings: [], drift: [] } })
    expect(wire.requests.find((r) => r.key === "endpoint:GET /api/orders")?.boundPlanned).toBe(true)
  })
  it("replaces its own actions on every run, keeps the hand-written ones, and is idempotent", () => {
    const doc = prepared()
    const hand = { id: "logout", kind: "local", localReason: "only clears the session" } as never
    const stale = { id: "cv-old", kind: "navigate", to: "screen:web/orders", el: "gone" } as never
    const base = { ...screenOf("screen:web/login"), actions: [hand, stale] } as DesignScreen
    const once = projectScreen(base, doc)
    expect(once.screen.actions.map((a) => a.id)).toEqual(["logout", "cv-l-btn", "cv-l-btn-2"])
    const twice = projectScreen(once.screen, doc)
    expect(twice.changed).toBe(false)
    expect(twice.screen).toBe(once.screen)
    // a link removed from the canvas leaves the screen
    const cleared = applyLinkOp(doc, { op: "clear", node: "L-btn" })
    const gone = projectScreen(once.screen, cleared.ok ? cleared.doc : doc)
    expect(gone.screen.actions.map((a) => a.id)).toEqual(["logout", "cv-l-btn"])
  })
  it("one transition drawn on the phone and the web board of a screen is one action", () => {
    let doc = prepared()
    const web: Board = { header: { id: "LW", name: "Вход", page: "p", x: 0, y: 1000, screen: "screen:web/login", dev: "web1200" }, nodes: [{ id: "LW", type: "FRAME", name: "Вход", w: 1200, h: 800 } as CanvasNode, { id: "LW-btn", type: "FRAME", name: "Button", p: "LW", w: 200, h: 48 } as CanvasNode, { id: "LW-t", type: "TEXT", name: "t", p: "LW-btn", characters: "Войти" } as CanvasNode] }
    doc = { ...doc, boards: [...doc.boards, web] }
    const r = applyLinkOp(doc, { op: "add", node: "LW-btn", spec: { on: "click", do: "go", to: "O" } }); if (!r.ok) throw new Error(r.error)
    expect(projectScreen(screenOf("screen:web/login"), r.doc).screen.actions.filter((a) => a.kind === "navigate")).toHaveLength(1)
  })
  it("labels a button by its text", () => {
    const doc = appDoc()
    expect(labelOfNode(doc.boards[0]!, "L-btn")).toBe("Войти")
    expect(labelOfNode(doc.boards[0]!, "L")).toBe("Email")
  })
})

describe("flows to journeys", () => {
  it("walks the transitions from the flow's start board, each screen once, and lists boards with no screen", () => {
    let doc = appDoc()
    for (const op of [{ op: "add", node: "L-btn", spec: { on: "click", do: "go", to: "O" } }, { op: "add", node: "O-back", spec: { on: "click", do: "go", to: "L" } }, { op: "add", node: "O-c0", spec: { on: "click", do: "go", to: "E" } }]) { const r = applyLinkOp(doc, op as never); if (!r.ok) throw new Error(r.error); doc = r.doc }
    const [one] = journeysOfFlows(doc)
    expect(one!.journey).toMatchObject({ key: "journey:vkhod-v-magazin", name: "Вход в магазин", successEnd: "screen:web/orders" })
    expect(one!.journey.steps.map((s) => s.ref)).toEqual(["screen:web/login", "screen:web/orders"])
    expect(one!.unlinked).toEqual(["E"])
    expect(parseDesignFile("journey", serializeDesignFile("journey", one!.journey).ok ? (serializeDesignFile("journey", one!.journey) as { text: string }).text : "").ok).toBe(true)
  })
  it("a flow whose boards have no screens gives nothing", () => {
    expect(journeysOfFlows(fx())).toEqual([])
  })
})

describe("review fixes", () => {
  const withSet = (): CanvasDocument => {
    const doc = appDoc()
    const node = doc.boards[0]!.nodes.find((n) => n.id === "L-btn")!
    node.interactions = [{ trigger: { type: "ON_CLICK" }, actions: [{ type: "SET_VARIABLE", variableId: "v1" }, { type: "NODE", destinationId: "O", navigation: "NAVIGATE", transition: null }] }] as never
    return doc
  }
  it("editing or removing one action keeps the other actions of its interaction", () => {
    const doc = withSet()
    const links = readLinks(doc).filter((l) => l.node === "L-btn")
    expect(links.map((l) => [l.id, l.do])).toEqual([["L-btn#0", "set"], ["L-btn#0.1", "go"]])
    const r = applyLinkOp(doc, { op: "set", link: "L-btn#0.1", spec: { on: "hover" } })
    if (!r.ok) throw new Error(r.error)
    const i = r.doc.boards[0]!.nodes.find((n) => n.id === "L-btn")!.interactions![0]!
    expect(i.actions).toHaveLength(2)
    expect((i.actions![0] as { type: string }).type).toBe("SET_VARIABLE")
    expect((i.actions![1] as unknown as { destinationId: string }).destinationId).toBe("O")
    const rm = applyLinkOp(doc, { op: "remove", link: "L-btn#0.1" })
    if (!rm.ok) throw new Error(rm.error)
    expect(rm.doc.boards[0]!.nodes.find((n) => n.id === "L-btn")!.interactions![0]!.actions).toHaveLength(1)
  })
  it("refuses to rewrite a set or conditional action", () => {
    const r = applyLinkOp(withSet(), { op: "set", link: "L-btn#0", spec: { on: "hover" } })
    expect(r.ok).toBe(false)
  })
  it("a trigger edit of an imported mailto link is allowed", () => {
    const doc = appDoc()
    doc.boards[0]!.nodes.find((n) => n.id === "L-btn")!.interactions = [{ trigger: { type: "ON_CLICK" }, actions: [{ type: "URL", url: "mailto:a@b.c" }] }] as never
    const r = applyLinkOp(doc, { op: "set", link: "L-btn#0", spec: { on: "hover" } })
    expect(r.ok).toBe(true)
    expect(applyLinkOp(doc, { op: "set", link: "L-btn#0", spec: { url: "javascript:alert(1)" } }).ok).toBe(false)
  })
  it("a cleared bind takes its canvas read and state out of the screen on the next sync; hand-written ones stay", () => {
    let doc = appDoc()
    const r = applyBindOp(doc, { op: "set", node: "O-list", bind: { kind: "list", endpoint: "GET /api/orders", states: { empty: "E" } } })
    if (!r.ok) throw new Error(r.error)
    doc = r.doc
    const hand = { ...screenOf("screen:web/orders"), data: [{ id: "me", reads: "endpoint:GET /api/me" }] } as unknown as DesignScreen
    const first = projectScreen(hand, doc)
    expect(first.screen.data.map((d) => d.id)).toEqual(["me", "orders"])
    const cleared = applyBindOp(doc, { op: "clear", node: "O-list" })
    if (!cleared.ok) throw new Error(cleared.error)
    const second = projectScreen(first.screen, cleared.doc)
    expect(second.changed).toBe(true)
    expect(second.screen.data.map((d) => d.id)).toEqual(["me"])
    expect(second.screen.states).toEqual([])
  })
  it("a bind drops unknown keys and takes its author from the caller", () => {
    const r = applyBindOp(appDoc(), { op: "set", node: "O-list", by: "agent", bind: { kind: "list", endpoint: "GET /api/orders", by: "owner", junk: "x".repeat(1000) } as never })
    if (!r.ok) throw new Error(r.error)
    const b = bindOf(r.doc.boards[1]!.nodes.find((n) => n.id === "O-list")!)!
    expect(b.by).toBe("agent")
    expect("junk" in b).toBe(false)
  })
})

describe("arrows over a row of boards", () => {
  const box = (i: number) => ({ x: i * 500, y: 0, w: 390, h: 844 })
  const ref = (id: string, board: string, toBoard: string): LinkRef => ({ id, node: `n${id}`, nodeName: id, board, index: 0, on: "click", do: "go", to: toBoard, toBoard, dangling: false })
  const geo = { board: (id: string) => box(Number(id)), node: (b: string) => ({ ...box(Number(b)), x: Number(b) * 500 + 20, y: 300, w: 100, h: 40 }), all: () => [0, 1, 2, 3].map(box), unit: 1 }
  it("goes above the row when a board stands between, each overlapping span on its own lane, onto its own spot of the target", () => {
    const [a, b, c] = overviewArrows([ref("a", "0", "3"), ref("b", "1", "3"), ref("c", "0", "1")], geo)
    expect(a!.path).toContain("Q")
    expect(a!.mid.y).toBeLessThan(0)
    expect(b!.mid.y).toBeLessThan(a!.mid.y)
    expect(b!.b.x).not.toBe(a!.b.x)
    expect(a!.b.y).toBe(0)
    // the neighbour is reached by the plain curve
    expect(c!.path).not.toContain("Q")
  })
  it("keeps the margin the same on the screen at any zoom", () => {
    const [near] = overviewArrows([ref("a", "0", "3")], { ...geo, unit: 1 })
    const [far] = overviewArrows([ref("a", "0", "3")], { ...geo, unit: 4 })
    expect(Math.abs(far!.mid.y)).toBeCloseTo(Math.abs(near!.mid.y) * 4, 5)
  })
})
