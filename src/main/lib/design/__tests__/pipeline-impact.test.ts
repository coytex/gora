import { describe, expect, it } from "vitest"
import { PIPELINE_LIMITS, type ImpactResult } from "../../../../shared/design-pipeline"
import { computeImpact, parseImpactTarget, type ImpactInput } from "../pipeline/impact"

// ---- builders: plain objects cast to the model types ----
interface ActionSpec { id: string; kind: "navigate" | "mutate" | "local"; to?: string; calls?: string }
const comp = (slug: string, uses: string[] = []) => ({ key: `component:${slug}`, purpose: "p", uses, states: [] })
const scr = (slug: string, o: { uses?: string[]; reads?: string[]; actions?: ActionSpec[] } = {}) => ({
  key: `screen:web/${slug}`, route: `/${slug}`, purpose: "p",
  regions: [{ id: "r", uses: o.uses ?? [] }],
  states: [],
  data: (o.reads ?? []).map((r, i) => ({ id: `d${i}`, reads: r })),
  actions: o.actions ?? [],
})
const jrn = (slug: string, steps: string[]) => ({ key: `journey:${slug}`, purpose: "p", steps: steps.map((ref) => ({ ref })), successEnd: steps[0] })
const tokens = (...keys: string[]) => ({ tokens: keys.map((key) => ({ key, type: "spacing", value: "1px" })), overrides: [] })

const model = (o: { components?: unknown[]; screens?: unknown[]; journeys?: unknown[]; brand?: unknown } = {}) =>
  ({ components: o.components ?? [], screens: o.screens ?? [], journeys: o.journeys ?? [], ...(o.brand ? { brand: o.brand } : {}) }) as never
const input = (m: unknown, view: unknown = null, tasks?: ImpactInput["tasks"]): ImpactInput => ({ model: m as never, view: view as never, tasks })

const ep = (key: string, method: string, path: string, extra: Record<string, unknown> = {}) => ({ kind: "endpoint", key, method, path, name: `${method} ${path}`, details: { ...extra } })
const tbl = (name: string, columns: string[] = []) => ({ kind: "table", key: `table:${name}`, name, details: { columns: columns.map((c) => ({ name: c, type: "text" })) } })
const lnk = (from: string, relation: string, to: string) => ({ kind: "link", key: `link:${from}>${relation}>${to}`, name: "", details: { from, to, relation } })
const field = (name: string, ref?: string) => ({ name, type: "string", ...(ref ? { ref } : {}) })

function ok(r: ReturnType<typeof computeImpact>): ImpactResult {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`)
  return r
}
const keys = (hits: { key: string }[]) => hits.map((h) => h.key)

describe("parseImpactTarget", () => {
  it("reads a request in the bare and the endpoint: forms as the canonical key", () => {
    expect(parseImpactTarget("GET /api/orders")).toEqual({ key: "endpoint:GET /api/orders", kind: "request" })
    expect(parseImpactTarget("endpoint:GET /api/orders/:id")).toEqual({ key: "endpoint:GET /api/orders/{}", kind: "request" })
    expect(parseImpactTarget("  GET   /api/orders/:id ")?.key).toBe("endpoint:GET /api/orders/{}")
  })
  it("reads tables and columns", () => {
    expect(parseImpactTarget("table:orders")).toEqual({ key: "table:orders", kind: "table" })
    expect(parseImpactTarget("table:orders.status")).toEqual({ key: "column:orders.status", kind: "column", table: "table:orders", column: "status" })
    expect(parseImpactTarget("column:orders.status")).toEqual({ key: "column:orders.status", kind: "column", table: "table:orders", column: "status" })
  })
  it("reads design keys", () => {
    expect(parseImpactTarget("token:color.accent")).toEqual({ key: "token:color.accent", kind: "token" })
    expect(parseImpactTarget("component:button")).toEqual({ key: "component:button", kind: "component" })
    expect(parseImpactTarget("screen:web/orders.list")).toEqual({ key: "screen:web/orders.list", kind: "screen" })
    expect(parseImpactTarget("screen:web/orders.list@cancel")).toEqual({ key: "screen:web/orders.list@cancel", kind: "action" })
    expect(parseImpactTarget("journey:cancel")).toEqual({ key: "journey:cancel", kind: "journey" })
    expect(parseImpactTarget("process:checkout")).toEqual({ key: "process:checkout", kind: "process" })
  })
  it("rejects garbage", () => {
    expect(parseImpactTarget("orders")).toBeNull()
    expect(parseImpactTarget("")).toBeNull()
    expect(parseImpactTarget("   ")).toBeNull()
    expect(parseImpactTarget("token:nodots")).toBeNull()
  })
})

describe("token change", () => {
  const m = model({
    brand: tokens("token:color.accent"),
    components: [comp("a", ["component:b"]), comp("b", ["token:color.accent"]), comp("unrelated", [])],
    screens: [scr("one", { uses: ["component:a"] }), scr("two", { uses: ["component:unrelated"] })],
    journeys: [jrn("j1", ["screen:web/one"]), jrn("j2", ["screen:web/two"])],
  })
  const r = ok(computeImpact("token:color.accent", input(m)))

  it("walks token -> components (transitive) -> screens -> journeys with depth and via", () => {
    expect(r.kind).toBe("token")
    expect(r.key).toBe("token:color.accent")
    expect(r.groups.components).toEqual([
      { key: "component:b", depth: 1, via: "token:color.accent" },
      { key: "component:a", depth: 2, via: "component:b" },
    ])
    expect(r.groups.screens).toEqual([{ key: "screen:web/one", depth: 3, via: "component:a" }])
    expect(r.groups.journeys).toEqual([{ key: "journey:j1", depth: 4, via: "screen:web/one" }])
  })
  it("counts, total and dependents agree", () => {
    expect(r.counts).toMatchObject({ components: 2, screens: 1, journeys: 1, actions: 0, tokens: 0, requests: 0, tables: 0, others: 0 })
    expect(r.total).toBe(4)
    expect(r.dependents).toEqual(["component:a", "component:b", "journey:j1", "screen:web/one"])
    expect(r.truncated).toBe(false)
    expect(r.dependents).not.toContain("screen:web/two")
  })
})

describe("cycle safety", () => {
  it("components that use each other end the walk, each listed once", () => {
    const m = model({
      brand: tokens("token:color.accent"),
      components: [comp("a", ["component:b", "token:color.accent"]), comp("b", ["component:a"])],
      screens: [scr("one", { uses: ["component:a"] })],
    })
    const r = ok(computeImpact("token:color.accent", input(m)))
    expect(r.dependents).toEqual(["component:a", "component:b", "screen:web/one"])
    expect(r.total).toBe(3)
    expect(new Set(r.dependents).size).toBe(r.dependents.length)
    const c = ok(computeImpact("component:a", input(m)))
    expect(c.dependents).toEqual(["component:b", "screen:web/one"])
  })
  it("screens that navigate to each other end the walk", () => {
    const nav = (to: string): ActionSpec[] => [{ id: "go", kind: "navigate", to }]
    const m = model({
      screens: [scr("a", { reads: ["endpoint:GET /api/x"], actions: nav("screen:web/b") }), scr("b", { actions: nav("screen:web/a") })],
      journeys: [jrn("j", ["screen:web/a"])],
    })
    const r = ok(computeImpact("screen:web/a", input(m)))
    expect(r.dependents).toEqual(["journey:j", "screen:web/b"])
    const q = ok(computeImpact("GET /api/x", input(m)))
    expect(q.dependents).toEqual(["journey:j", "screen:web/a"])
  })
})

describe("request change", () => {
  const nav = (to: string): ActionSpec[] => [{ id: "go", kind: "navigate", to }]
  const m = model({
    screens: [
      scr("reader", { reads: ["endpoint:GET /api/orders"] }),
      scr("caller", { actions: [{ id: "cancel", kind: "mutate", calls: "endpoint:GET /api/orders" }] }),
      scr("navigator", { actions: nav("screen:web/reader") }),
      scr("other", {}),
    ],
    journeys: [jrn("jr", ["screen:web/reader"]), jrn("jn", ["screen:web/navigator"])],
  })
  const view = { items: [ep("endpoint:GET /api/orders", "GET", "/api/orders")] }
  const r = ok(computeImpact("GET /api/orders", input(m, view)))

  it("hits readers, calling actions and their screens, and journeys; not navigators", () => {
    expect(r.kind).toBe("request")
    expect(r.key).toBe("endpoint:GET /api/orders")
    expect(keys(r.groups.screens).sort()).toEqual(["screen:web/caller", "screen:web/reader"])
    expect(keys(r.groups.actions)).toEqual(["screen:web/caller@cancel"])
    expect(keys(r.groups.journeys)).toEqual(["journey:jr"])
    expect(r.dependents).not.toContain("screen:web/navigator")
    expect(r.dependents).not.toContain("journey:jn")
    expect(r.dependents).not.toContain("screen:web/other")
  })
  it("depths: action 1, its screen 2, reader screen 1", () => {
    expect(r.groups.actions[0]).toMatchObject({ depth: 1, via: "endpoint:GET /api/orders" })
    expect(r.groups.screens.find((s) => s.key === "screen:web/caller")).toMatchObject({ depth: 2, via: "screen:web/caller@cancel" })
    expect(r.groups.screens.find((s) => s.key === "screen:web/reader")).toMatchObject({ depth: 1 })
    expect(r.total).toBe(4)
  })
})

describe("screen change", () => {
  it("hits journeys stepping on it and screens navigating to it, one step only", () => {
    const m = model({
      screens: [
        scr("target"),
        scr("nav1", { actions: [{ id: "go", kind: "navigate", to: "screen:web/target" }] }),
        scr("nav2", { actions: [{ id: "go", kind: "navigate", to: "screen:web/nav1" }] }),
      ],
      journeys: [jrn("jt", ["screen:web/target"]), jrn("jnav", ["screen:web/nav1"])],
    })
    const r = ok(computeImpact("screen:web/target", input(m)))
    expect(r.kind).toBe("screen")
    expect(keys(r.groups.journeys)).toEqual(["journey:jt"])
    expect(keys(r.groups.screens)).toEqual(["screen:web/nav1"])
    expect(r.dependents).toEqual(["journey:jt", "screen:web/nav1"])
    expect(r.dependents).not.toContain("journey:jnav")
    expect(r.dependents).not.toContain("screen:web/nav2")
  })
})

describe("table and column change", () => {
  const nav = (to: string): ActionSpec[] => [{ id: "go", kind: "navigate", to }]
  const m = model({
    screens: [
      scr("list", { reads: ["endpoint:GET /api/orders"] }),
      scr("edit", { actions: [{ id: "save", kind: "mutate", calls: "endpoint:POST /api/orders" }] }),
      scr("users", { reads: ["endpoint:GET /api/users"] }),
      scr("nav", { actions: nav("screen:web/list") }),
    ],
  })
  const baseItems = (statusRef?: string) => [
    tbl("orders", ["id", "status"]), tbl("users", ["id"]),
    ep("endpoint:GET /api/orders", "GET", "/api/orders", { outputs: [{ fields: [field("id"), field("state", statusRef)] }] }),
    ep("endpoint:POST /api/orders", "POST", "/api/orders", { inputs: [{ fields: [field("note")] }] }),
    ep("endpoint:GET /api/users", "GET", "/api/users"),
    lnk("endpoint:GET /api/orders", "reads", "table:orders"),
    lnk("endpoint:POST /api/orders", "writes", "table:orders"),
    lnk("endpoint:GET /api/users", "reads", "table:users"),
  ]

  it("table: endpoints (requests) then the screens and actions that use them", () => {
    const r = ok(computeImpact("table:orders", input(m, { items: baseItems() })))
    expect(r.kind).toBe("table")
    expect(keys(r.groups.requests).sort()).toEqual(["endpoint:GET /api/orders", "endpoint:POST /api/orders"])
    expect(r.groups.requests.every((h) => h.depth === 1 && h.via === "table:orders")).toBe(true)
    expect(keys(r.groups.screens).sort()).toEqual(["screen:web/edit", "screen:web/list"])
    expect(keys(r.groups.actions)).toEqual(["screen:web/edit@save"])
    expect(r.dependents).not.toContain("endpoint:GET /api/users")
    expect(r.dependents).not.toContain("screen:web/users")
    expect(r.dependents).not.toContain("screen:web/nav")
  })

  it("column named by a field ref: only that endpoint", () => {
    const r = ok(computeImpact("table:orders.status", input(m, { items: baseItems("orders.status") })))
    expect(r.kind).toBe("column")
    expect(r.key).toBe("column:orders.status")
    expect(keys(r.groups.requests)).toEqual(["endpoint:GET /api/orders"])
    expect(keys(r.groups.screens)).toEqual(["screen:web/list"])
    expect(r.notes).toEqual([])
  })

  it("column named by no field: all endpoints touching the table, with a note", () => {
    const r = ok(computeImpact("column:orders.status", input(m, { items: baseItems() })))
    expect(keys(r.groups.requests).sort()).toEqual(["endpoint:GET /api/orders", "endpoint:POST /api/orders"])
    expect(r.notes.length).toBeGreaterThan(0)
    expect(r.notes.join(" ")).toContain("status")
    expect(r.notes.join(" ")).toContain("table:orders")
  })
})

describe("unknown keys", () => {
  const m = model({ screens: [scr("a", { reads: ["endpoint:GET /api/orders"] })] })
  const view = { items: [ep("endpoint:GET /api/orders", "GET", "/api/orders")] }
  for (const key of ["POST /nope", "screen:web/missing", "not a key at all", "token:color.nothing", "table:ghost", "column:ghost.col"]) {
    it(`fails for ${JSON.stringify(key)}`, () => {
      const r = computeImpact(key, input(m, view))
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.error.length).toBeGreaterThan(0)
    })
  }
})

describe("tasks", () => {
  const m = model({
    brand: tokens("token:color.accent"),
    components: [comp("btn", ["token:color.accent"])],
    screens: [scr("a", { uses: ["component:btn"], reads: ["endpoint:GET /api/orders"] }), scr("b", { reads: ["endpoint:GET /api/other"] })],
  })
  const view = { items: [ep("endpoint:GET /api/orders", "GET", "/api/orders"), ep("endpoint:GET /api/other", "GET", "/api/other")] }
  const tasks = [
    { key: "screen:web/a", taskId: "t-a", title: "A", status: "todo" },
    { key: "screen:web/b", taskId: "t-b", title: "B", status: "todo" },
    { key: "base", taskId: "t-base", title: "Base", status: "done" },
    { key: "endpoint:GET /api/orders", taskId: "t-ep", title: "Orders", status: "todo" },
  ]
  it("a token change returns the base task and the screen tasks it hits", () => {
    const r = ok(computeImpact("token:color.accent", input(m, view, tasks)))
    expect(r.tasks.map((t) => t.taskId).sort()).toEqual(["t-a", "t-base"])
    expect(r.tasks.find((t) => t.taskId === "t-a")).toEqual({ taskId: "t-a", title: "A", status: "todo", key: "screen:web/a" })
  })
  it("a request change returns the request's own task and the hit screens, no base", () => {
    const r = ok(computeImpact("GET /api/orders", input(m, view, tasks)))
    expect(r.tasks.map((t) => t.taskId).sort()).toEqual(["t-a", "t-ep"])
  })
  it("a screen change returns the screen's own task", () => {
    const r = ok(computeImpact("screen:web/b", input(m, view, tasks)))
    expect(r.tasks.map((t) => t.taskId)).toEqual(["t-b"])
  })
  it("a component change involves base", () => {
    const r = ok(computeImpact("component:btn", input(m, view, tasks)))
    expect(r.tasks.map((t) => t.taskId).sort()).toEqual(["t-a", "t-base"])
  })
})

describe("scale", () => {
  const N_SCREENS = 400, N_COMP = 300, N_JOURNEYS = 100, N_TOKENS = 600
  const tokenKeys = Array.from({ length: N_TOKENS }, (_, i) => `token:color.t${i}`)
  const components = Array.from({ length: N_COMP }, (_, i) => comp(`c${i}`, i === 0 ? [tokenKeys[0]!] : [`component:c${i - 1}`]))
  const screens = Array.from({ length: N_SCREENS }, (_, i) => scr(`s${i}`, { uses: [`component:c${N_COMP - 1}`], reads: ["endpoint:GET /api/all"] }))
  const journeys = Array.from({ length: N_JOURNEYS }, (_, i) => jrn(`j${i}`, [`screen:web/s${i}`, `screen:web/s${i + 100}`]))
  const m = model({ brand: tokens(...tokenKeys), components, screens, journeys })
  const view = { items: [ep("endpoint:GET /api/all", "GET", "/api/all")] }

  it("a token at the bottom of the chain: fast, exact counts, capped listing", () => {
    const t0 = performance.now()
    const r = ok(computeImpact("token:color.t0", input(m, view)))
    expect(performance.now() - t0).toBeLessThan(1000)
    expect(r.counts.components).toBe(N_COMP)
    expect(r.counts.screens).toBe(N_SCREENS)
    expect(r.counts.journeys).toBe(N_JOURNEYS)
    expect(r.total).toBe(N_COMP + N_SCREENS + N_JOURNEYS)
    expect(r.dependents).toHaveLength(r.total)
    expect(r.groups.components).toHaveLength(PIPELINE_LIMITS.impactListed)
    expect(r.groups.screens).toHaveLength(PIPELINE_LIMITS.impactListed)
    expect(r.groups.journeys).toHaveLength(N_JOURNEYS)
    expect(r.truncated).toBe(true)
    // listed in depth order: the first component is the nearest, the chain end is the deepest
    expect(r.groups.components[0]).toMatchObject({ key: "component:c0", depth: 1 })
    expect(Math.max(...r.groups.screens.map((s) => s.depth))).toBeLessThanOrEqual(N_COMP + 1)
  })

  it("a request used by every screen: fast, total right", () => {
    const t0 = performance.now()
    const r = ok(computeImpact("GET /api/all", input(m, view)))
    expect(performance.now() - t0).toBeLessThan(1000)
    expect(r.counts.screens).toBe(N_SCREENS)
    expect(r.counts.journeys).toBe(N_JOURNEYS)
    expect(r.total).toBe(N_SCREENS + N_JOURNEYS)
    expect(r.groups.screens).toHaveLength(PIPELINE_LIMITS.impactListed)
    expect(r.truncated).toBe(true)
  })
})

describe("unit-scoped endpoints", () => {
  it("a design ref without a unit resolves to the structure's unit-prefixed key", () => {
    const m = model({ screens: [scr("a", { reads: ["endpoint:GET /api/orders"] }), scr("b")] })
    const view = {
      items: [
        ep("endpoint:api/GET /api/orders", "GET", "/api/orders"),
        tbl("orders"),
        lnk("endpoint:api/GET /api/orders", "reads", "table:orders"),
      ],
    }
    const r = ok(computeImpact("GET /api/orders", input(m, view)))
    expect(r.key).toBe("endpoint:api/GET /api/orders")
    expect(keys(r.groups.screens)).toEqual(["screen:web/a"])
    const t = ok(computeImpact("table:orders", input(m, view)))
    expect(keys(t.groups.requests)).toEqual(["endpoint:api/GET /api/orders"])
    expect(keys(t.groups.screens)).toEqual(["screen:web/a"])
  })

  it("an ambiguous match is not resolved: the key stays as written", () => {
    const m = model({ screens: [scr("a", { reads: ["endpoint:GET /api/orders"] })] })
    const view = { items: [ep("endpoint:api/GET /api/orders", "GET", "/api/orders"), ep("endpoint:admin/GET /api/orders", "GET", "/api/orders")] }
    const r = ok(computeImpact("GET /api/orders", input(m, view)))
    expect(r.key).toBe("endpoint:GET /api/orders")
    expect(keys(r.groups.screens)).toEqual(["screen:web/a"])
  })
})
