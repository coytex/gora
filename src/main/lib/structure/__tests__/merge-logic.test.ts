import { describe, expect, it } from "vitest"
import type {
  CodeSnapshot, FlowView, LogicSnapshot, NotesState, ProcessesState, SeqItem, StoredProcess, StructureItemView, StructurePlan, StructureStatus, StructureView,
} from "../../../../shared/structure"
import { catalogs } from "../../../../shared/i18n/catalogs"
import { createTranslator } from "../../../../shared/i18n"
import { mergeStructure } from "../merge"
import { attachLogicSummary, autoSeed, buildFlowView, buildMapModel, buildProcessViews, resolveEndpointRef } from "../merge-logic"
import { allSteps, extractFixture } from "./helpers"

const NOW = 1_760_000_000_000
const translate = createTranslator(catalogs)
const t = (key: string, params?: Record<string, string | number>) => translate("ru", key, params)
const POST = "endpoint:POST /api/v1/orders"
const GET1 = "endpoint:GET /api/v1/orders/{}"
const CANCEL = "endpoint:POST /api/v1/orders/{}/cancel"

async function world(opts: { plan?: boolean | "other"; claims?: string[] } = {}) {
  const { root, result } = extractFixture()
  const r = await result
  const snapshot: CodeSnapshot = { v: 1, source: "main", root, extractedAt: NOW, durationMs: 0, filesScanned: r.filesScanned, stacks: r.stacks, truncated: false, warnings: [], items: r.items }
  const node = (method: "GET" | "POST", path: string, summary: string) => ({ key: `endpoint:${method} ${path}`, kind: "endpoint" as const, name: `${method} ${path}`, method, path, summary, rev: 1, createdAt: NOW, updatedAt: NOW })
  const otherPlan: StructurePlan = { v: 1, rev: 1, approvedRev: 1, approvedAt: NOW, links: [], updatedAt: NOW, nodes: [{ key: "table:unrelated", kind: "table", name: "unrelated", summary: "", rev: 1, createdAt: NOW, updatedAt: NOW }] }
  const plan: StructurePlan | null = opts.plan === "other" ? otherPlan : opts.plan
    ? { v: 1, rev: 1, approvedRev: 1, approvedAt: NOW, links: [], updatedAt: NOW, nodes: [node("POST", "/api/v1/orders", "Оформить заказ"), node("GET", "/api/v1/orders/{}", "Посмотреть заказ"), node("POST", "/api/v1/orders/{}/cancel", "Отменить заказ")] }
    : null
  const claims = opts.claims ? { v: 1 as const, claims: opts.claims.map((key) => ({ key, chatId: "c1", at: NOW })) } : null
  const view = mergeStructure({ plan, main: snapshot, overlays: [], reported: null, claims, now: NOW })
  // the shop fixture has a web app; most tests want none (the lane test adds it back)
  const logic: LogicSnapshot = { ...r.logic, source: "main", extractedAt: NOW, apps: [], clientCalls: [] }
  return { view, logic }
}

const msgs = (items: readonly SeqItem[]): Extract<SeqItem, { t: "msg" }>[] =>
  items.flatMap((i) => (i.t === "msg" ? [i] : [...msgs(i.items), ...(i.else ? msgs(i.else) : [])]))

describe("resolveEndpointRef", () => {
  it("accepts a canonical key, 'METHOD /path' with parameter names, and a unique suffix", async () => {
    const { view } = await world()
    expect(resolveEndpointRef(view, POST)).toBe(POST)
    expect(resolveEndpointRef(view, "POST /api/v1/orders")).toBe(POST)
    expect(resolveEndpointRef(view, "GET /api/v1/orders/:id")).toBe(GET1)
    expect(resolveEndpointRef(view, "POST /orders")).toBe(POST)
    expect(resolveEndpointRef(view, "GET /nothing")).toBeNull()
    // two endpoints end with /products: ambiguous suffixes are never guessed
    expect(resolveEndpointRef(view, "GET /{}")).toBeNull()
  })
})

describe("buildFlowView", () => {
  const post = async () => {
    const w = await world({ plan: true })
    const flow = w.logic.flows.find((f) => f.key === POST)!
    return { ...w, flow, ids: allSteps(flow.steps).map((s) => s.id), top: flow.steps.map((s) => s.id) }
  }

  it("carries the endpoint status, owner status, stats and honest flags", async () => {
    const { view, logic } = await post()
    const fv = buildFlowView(view, logic, null, POST, NOW)
    expect(fv).toMatchObject({ key: POST, endpointStatus: "live", ownerStatus: "ok", hasCode: true, truncated: false, inexact: false, stale: false, orphanedNotes: 0 })
    expect(fv.stats).toMatchObject({ external: 1, tablesRead: 1, tablesWritten: 2, described: 0, exits: 2 })
    expect(fv.outcomes.map((o) => o.status)).toEqual([201, 200])
  })

  it("is stale when the snapshot is old, and resolves 'METHOD /path' keys", async () => {
    const { view, logic } = await post()
    const fv = buildFlowView(view, logic, null, "POST /api/v1/orders", NOW + 3_600_000)
    expect(fv.key).toBe(POST)
    expect(fv.stale).toBe(true)
  })

  it("a draft endpoint has no code flow, only its planned extra steps (dashed)", async () => {
    const { view, logic } = await post()
    const notes: NotesState = { v: 1, updatedAt: NOW, flows: { [CANCEL]: { notes: {}, extra: [{ id: "e1", after: null, kind: "db", text: "Find the order", planned: true }] } } }
    const fv = buildFlowView(view, logic, notes, CANCEL, NOW)
    expect(fv).toMatchObject({ hasCode: false, endpointStatus: "draft", ownerStatus: "planned" })
    expect(fv.steps).toHaveLength(1)
    expect(fv.steps[0]).toMatchObject({ id: "e1", kind: "db", planned: true, confidence: "ai", note: { text: "Find the order", source: "ai" } })
  })

  it("notes attach by step id, at any depth", async () => {
    const { view, logic, ids } = await post()
    const deep = allSteps(logic.flows.find((f) => f.key === POST)!.steps).find((s) => s.kind === "db")!
    const notes: NotesState = { v: 1, updatedAt: NOW, flows: { [POST]: { notes: { [deep.id]: { text: "Reads products", at: NOW } }, extra: [] } } }
    const fv = buildFlowView(view, logic, notes, POST, NOW)
    const found = JSON.stringify(fv.steps)
    expect(found).toContain("Reads products")
    expect(fv.stats.described).toBe(1)
    expect(ids).toContain(deep.id)
  })

  it("splices extra steps after their top-level step; a missing anchor goes last and is counted", async () => {
    const { view, logic, top } = await post()
    const notes: NotesState = {
      v: 1, updatedAt: NOW,
      flows: { [POST]: { notes: {}, extra: [
        { id: "first", after: null, kind: "note", text: "Before everything", planned: true },
        { id: "mid", after: top[1]!, kind: "call", text: "Also sends a mail", evidence: [{ file: "apps/api/src/services/orders.ts", line: 3 }] },
        { id: "lost", after: "does-not-exist", kind: "respond", text: "Anchor is gone", planned: true },
      ] } },
    }
    const fv = buildFlowView(view, logic, notes, POST, NOW)
    const order = fv.steps.map((s) => s.id)
    expect(order[0]).toBe("first")
    expect(order.indexOf("mid")).toBe(order.indexOf(top[1]!) + 1)
    expect(order[order.length - 1]).toBe("lost")
    expect(fv.orphanedNotes).toBe(1)
    expect(fv.steps.find((s) => s.id === "mid")).toMatchObject({ confidence: "ai" })
    expect(fv.steps.find((s) => s.id === "mid")?.planned).toBeUndefined()
    expect(fv.steps.find((s) => s.id === "first")?.planned).toBe(true)
  })

  it("notes whose step id is not in the current flow are hidden and counted as orphaned", async () => {
    const { view, logic } = await post()
    const notes: NotesState = { v: 1, updatedAt: NOW, flows: { [POST]: { notes: { gone: { text: "Stale sentence", at: NOW } }, extra: [] } } }
    const fv = buildFlowView(view, logic, notes, POST, NOW)
    expect(JSON.stringify(fv.steps)).not.toContain("Stale sentence")
    expect(fv.orphanedNotes).toBe(1)
  })
})

describe("buildProcessViews", () => {
  const stored = (id: string, refs: string[], extra: Partial<StoredProcess> = {}): StoredProcess => ({
    id, name: id, summary: `${id} summary`, source: "ai", endpoints: refs.map((ref) => ({ ref })), rev: 1, updatedAt: NOW, ...extra,
  })
  const state = (...processes: StoredProcess[]): ProcessesState => ({ v: 1, processes, updatedAt: NOW })
  const build = (w: Awaited<ReturnType<typeof world>>, processes: ProcessesState | null, notes: NotesState | null = null) =>
    buildProcessViews({ view: w.view, logic: w.logic, notes, processes, now: NOW, t })

  const statusOf = async (planned: boolean | "other", claims?: string[]): Promise<StructureStatus> => {
    const w = await world({ plan: planned, claims })
    return build(w, state(stored("p", [POST])))[0]!.status
  }

  it("process status: live, found, in_work (claimed), draft, diverged and mixed", async () => {
    expect(await statusOf(true)).toBe("live")
    // no plan at all: code-only work is simply working; with a plan that does not list it, it is «found»
    expect(await statusOf(false)).toBe("live")
    expect(await statusOf("other")).toBe("found")
    expect(await statusOf(true, [POST])).toBe("in_work")
    const w = await world({ plan: true })
    expect(build(w, state(stored("p", [CANCEL])))[0]!.status).toBe("draft")
    expect(build(w, state(stored("p", [POST, CANCEL])))[0]!.status).toBe("in_work")
    const diverged = w.view.items.map((i): StructureItemView => (i.key === POST ? { ...i, status: "diverged" } : i))
    expect(build({ ...w, view: { ...w.view, items: diverged } }, state(stored("p", [POST, GET1])))[0]!.status).toBe("diverged")
  })

  it("owner status, counts and a plain headline", async () => {
    const w = await world({ plan: true })
    const p = build(w, state(stored("p", [POST, GET1, CANCEL])))[0]!
    expect(p.ownerStatus).toBe("planned")
    expect(p.counts.planned).toBeGreaterThan(0)
    expect(p.counts.ok).toBeGreaterThan(0)
    expect(p.stepCount).toBe(p.counts.ok + p.counts.planned + p.counts.attention)
    expect(p.headline).toMatch(/в планах/)
    const ok = build(w, state(stored("q", [POST])))[0]!
    expect(ok.headline).toMatch(/всё работает|all working/)
    const attention = await world({ plan: "other" })
    expect(build(attention, state(stored("r", [POST])))[0]!.headline).toMatch(/внимания|attention/)
    const noPlan = await world({ plan: false })
    expect(build(noPlan, state(stored("r", [POST])))[0]!.headline).toMatch(/всё работает|all working/)
  })

  it("the sequence: lanes, request, tx fragment, error alt fragment, dashed returns, notes and owner status per message", async () => {
    const w = await world({ plan: true })
    const flow = w.logic.flows.find((f) => f.key === POST)!
    const dbStep = allSteps(flow.steps).find((s) => s.kind === "db" && s.op === "select")!
    const notes: NotesState = { v: 1, updatedAt: NOW, flows: { [POST]: { notes: { [dbStep.id]: { text: "Looks up products", at: NOW } }, extra: [] } } }
    const p = build(w, state(stored("p", [POST], { endpoints: [{ ref: POST, label: "Place order" }] })), notes)[0]!
    expect(p.actors.map((a) => a.kind)).toEqual(["client", "api", "db", "external"])
    expect(p.actors.find((a) => a.kind === "external")).toMatchObject({ ref: "service:api-payments-example" })
    const all = msgs(p.items)
    expect(all[0]).toMatchObject({ kind: "request", from: "client", to: "api", label: "Place order", status: "ok" })
    expect(p.items.some((i) => i.t === "frag" && i.kind === "tx")).toBe(true)
    const select = all.find((m) => m.kind === "db" && m.label === "SELECT products")!
    expect(select).toMatchObject({ from: "api", to: "db", note: "Looks up products", ref: { flowKey: POST, stepId: dbStep.id } })
    const next = all[all.indexOf(select) + 1]!
    expect(next).toMatchObject({ kind: "return", from: "db", to: "api", dashed: true })
    expect(all.find((m) => m.kind === "external")).toMatchObject({ to: "ext:service:api-payments-example" })
    expect(all[all.length - 1]).toMatchObject({ kind: "respond", from: "api", to: "client", dashed: true, label: "201 / 200" })
  })

  it("a branch with an exit is an alt fragment holding a return with the status", async () => {
    const w = await world({ plan: true })
    const syntheticFlow = {
      key: POST, entry: { kind: "endpoint" as const, endpoint: POST }, truncated: false, inexact: false, outcomes: [],
      steps: [{ id: "b1", kind: "branch" as const, label: "x", cond: "unavailable.length", evidence: [{ file: "a.ts", line: 1 }], confidence: "exact" as const, then: [], exit: { status: 422, errorKind: "custom" as const, code: "product_unavailable" } }],
    }
    const logic = { ...w.logic, flows: [syntheticFlow] }
    const p = buildProcessViews({ view: w.view, logic, notes: null, processes: state(stored("p", [POST])), now: NOW, t })[0]!
    const alt = p.items.find((i) => i.t === "frag" && i.kind === "alt")
    expect(alt).toMatchObject({ t: "frag", cond: "unavailable.length" })
    expect(msgs([alt!])).toEqual([expect.objectContaining({ kind: "return", label: "422", dashed: true })])
  })

  it("with nothing stored, the auto processes are one per resource, in route order, marked auto", async () => {
    const w = await world({ plan: true })
    const list = build(w, null)
    expect(list.every((p) => p.source === "auto" && p.described === false)).toBe(true)
    const names = list.map((p) => p.id)
    for (const id of ["auto-orders", "auto-products", "auto-auth", "auto-settings", "auto-widgets"]) expect(names).toContain(id)
    const orders = list.find((p) => p.id === "auto-orders")!
    expect(orders.name).toBe("Orders")
    expect(orders.endpoints.map((e) => e.key)[0]).toBe("endpoint:GET /api/v1/orders")
  })

  it("with stored processes the rest of the endpoints form the «not in any process» bucket", async () => {
    const w = await world({ plan: true })
    const list = build(w, state(stored("checkout", [POST, GET1])))
    expect(list.map((p) => p.id)).toEqual(["checkout", "auto-rest"])
    const rest = list[1]!
    expect(rest.source).toBe("auto")
    expect(rest.endpoints.map((e) => e.key)).not.toContain(POST)
    expect(rest.endpoints.length).toBeGreaterThan(5)
  })

  it("an unresolved endpoint ref is flagged, not dropped; ownerName wins over name; hidden is flagged", async () => {
    const w = await world({ plan: true })
    const list = build(w, state(stored("p", [POST, "GET /nowhere"], { ownerName: "Mine", hidden: true })))
    const p = list[0]!
    expect(p.name).toBe("Mine")
    expect(p.hidden).toBe(true)
    expect(p.endpoints.map((e) => [e.resolved, e.key])).toEqual([[true, POST], [false, "GET /nowhere"]])
    expect(autoSeed(w.view, "auto-orders")?.endpoints.length).toBeGreaterThan(0)
    expect(autoSeed(w.view, "auto-nothing")).toBeNull()
  })

  it("an app that calls the endpoint becomes the client lane", async () => {
    const w = await world({ plan: true })
    const logic: LogicSnapshot = {
      ...w.logic, apps: [{ key: "app:web", name: "Web shop", dir: "apps/web" }],
      clientCalls: [{ app: "app:web", method: "POST", pathShape: "/api/v1/orders", endpoint: POST, evidence: [{ file: "apps/web/a.ts", line: 1 }] }],
    }
    const p = buildProcessViews({ view: w.view, logic, notes: null, processes: state(stored("p", [POST])), now: NOW })[0]!
    expect(p.actors[0]).toMatchObject({ id: "app:web", kind: "client", label: "Web shop" })
    expect(msgs(p.items)[0]).toMatchObject({ from: "app:web", kind: "request" })
  })
})

describe("attachLogicSummary and the map", () => {
  it("sets item.flow on endpoints that have a flow and fills the small logic summary", async () => {
    const { view, logic } = await world({ plan: true })
    const notes: NotesState = { v: 1, updatedAt: NOW, flows: { [POST]: { notes: { x: { text: "n", at: NOW } }, extra: [{ id: "e", after: null, kind: "note", text: "t", planned: true }] } } }
    const out = attachLogicSummary({ ...view }, logic, notes, null)
    const item = out.items.find((i) => i.key === POST)!
    expect(item.flow).toMatchObject({ steps: expect.any(Number), exits: 2, described: 1 })
    expect(out.items.find((i) => i.key === CANCEL)!.flow).toBeUndefined()
    expect(out.items.find((i) => i.kind === "table")!.flow).toBeUndefined()
    expect(out.logic).toMatchObject({ hasLogic: true, flows: logic.flows.length, apps: 0, autoProcesses: true })
    expect(attachLogicSummary({ ...view }, null, null, null).logic).toEqual({ hasLogic: false, flows: 0, apps: 0, processes: expect.any(Number), autoProcesses: true })
  })

  it("buildMapModel names endpoint, table and service nodes and counts unmatched client calls", async () => {
    const { view, logic } = await world({ plan: true })
    const withCalls: LogicSnapshot = { ...logic, clientCalls: [{ app: "app:web", method: "GET", pathShape: "/x", endpoint: null, evidence: [{ file: "a.ts", line: 1 }] }] }
    const m = buildMapModel(view, withCalls)
    expect(m.unmatchedClientCalls).toBe(1)
    expect(m.nodes.find((n) => n.key === POST)).toMatchObject({ kind: "endpoint", label: "POST /api/v1/orders", group: "orders" })
    expect(m.nodes.find((n) => n.key === "table:orders")).toMatchObject({ kind: "table", label: "orders" })
    expect(m.nodes.find((n) => n.key === "service:api-payments-example")).toMatchObject({ kind: "service", label: "api.payments.example" })
    expect(m.edges.length).toBeGreaterThan(5)
    expect(buildMapModel(view, null)).toEqual({ nodes: [], edges: [], apps: [], unmatchedClientCalls: 0, truncated: false })
  })
})

// keep the type import used
export type _Unused = FlowView | StructureView
