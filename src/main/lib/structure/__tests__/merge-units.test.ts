import { describe, expect, it } from "vitest"
import { codeSnapshotSchema, structurePlanSchema, unitSchema, type CodeSnapshot, type StructureView } from "../../../../shared/structure"
import { applyPlanOps, loadPlan, setStructureEnabled } from "../kv-store"
import { mergeStructure } from "../merge"
import { buildMapModel } from "../merge-logic"
import { refreshStructure } from "../refresh"
import { runStructureTool } from "../tool-run"
import { buildStructureView, draftModeOf } from "../view"
import { copyFixture, copyMonorepo } from "./helpers"
import { memoryKv } from "./memory-kv"

const t = (key: string, p?: Record<string, string | number>) => `${key}${p ? ` ${JSON.stringify(p)}` : ""}`
const NOW = 1_800_000_000_000

async function monoView(): Promise<{ view: StructureView; kv: ReturnType<typeof memoryKv>; root: string }> {
  const kv = memoryKv()
  const root = copyMonorepo()
  setStructureEnabled("p", true, kv)
  const r = await refreshStructure({ projectId: "p", root, projectPath: root }, { sqlite: kv, extractorOptions: { t } })
  expect(r.ok).toBe(true)
  return { view: buildStructureView("p", NOW, { sqlite: kv, isChatActive: () => false }), kv, root }
}

describe("the merged view of a multi-unit project", () => {
  it("lists the units (stable order) with counts and links", async () => {
    const { view } = await monoView()
    expect(view.units?.map((u) => u.key)).toEqual(["api", "billing", "ledger", "reports", "worker"])
    const by = Object.fromEntries(view.units!.map((u) => [u.key, u]))
    expect(by.api!.counts).toEqual({ endpoints: 3, tables: 1, queues: 1, external: 0 })
    expect(by.billing!.counts).toEqual({ endpoints: 2, tables: 1, queues: 0, external: 0 })
    expect(by.worker!.counts).toEqual({ endpoints: 0, tables: 0, queues: 1, external: 0 })
    expect(by.reports!.counts).toEqual({ endpoints: 2, tables: 0, queues: 0, external: 0 })
    expect(by.ledger!.counts).toEqual({ endpoints: 0, tables: 0, queues: 0, external: 0 })
    expect(by.api!.links).toEqual([
      { to: "billing", relation: "calls", count: 1, likely: false },
      { to: "billing", relation: "references", count: 1, likely: true },
      { to: "worker", relation: "publishes", count: 1, likely: false },
    ])
    expect(by.worker!.links).toEqual([])
    expect(by.reports).toMatchObject({ recognised: true, runtime: "python" })
    expect(by.ledger).toMatchObject({ recognised: false, runtime: "go" })
  })

  it("sets item.unit on endpoints, tables and links; queues are project-wide", async () => {
    const { view } = await monoView()
    const item = (key: string) => view.items.find((i) => i.key === key)!
    expect(item("endpoint:api/GET /health").unit).toBe("api")
    expect(item("endpoint:billing/GET /health").unit).toBe("billing")
    expect(item("table:billing/users").unit).toBe("billing")
    expect(item("queue:order-created").unit).toBeUndefined()
    const calls = view.items.find((i) => i.kind === "link" && i.details.relation === "calls")!
    expect(calls.unit).toBe("api")
    expect(calls.dangling).toBeUndefined()
    const shared = view.items.find((i) => i.kind === "link" && i.details.relation === "references")!
    expect(shared.likely).toBe(true)
    expect(shared.dangling).toBeUndefined()
    expect(shared.name).toBe("api references billing")
  })

  it("carries the unrecognised-stack warning into code.warnings", async () => {
    const { view } = await monoView()
    expect(view.code.warnings).toContain('structure.units.unrecognisedWarning {"unit":"ledger","stacks":"gin"}')
  })

  it("computes the resource prefix per unit", () => {
    const snap = (items: CodeSnapshot["items"]): CodeSnapshot => ({ v: 1, source: "main", root: "/r", extractedAt: NOW, durationMs: 1, filesScanned: 1, stacks: ["hono"], truncated: false, warnings: [], items })
    const ev = [{ file: "a.ts", line: 1 }]
    const ep = (unit: string, path: string) => ({ key: `endpoint:${unit}/GET ${path}`, kind: "endpoint" as const, name: `GET ${path}`, method: "GET" as const, path, evidence: ev, confidence: "exact" as const, origin: "extractor" as const, unit })
    const view = mergeStructure({
      plan: null, overlays: [], reported: null, claims: null, now: NOW,
      main: snap([ep("a", "/api/v1/orders"), ep("a", "/api/v1/orders/{id}"), ep("b", "/internal/billing/charges"), ep("b", "/internal/billing/refunds")]),
    })
    const res = (k: string) => view.items.find((i) => i.key === k)!.resource
    // one shared prefix would have been empty; per unit each backend strips its own
    expect(res("endpoint:a/GET /api/v1/orders")).toBe("orders")
    expect(res("endpoint:b/GET /internal/billing/charges")).toBe("charges")
  })

  it("a single-unit view has no units and no unit on items", async () => {
    const kv = memoryKv()
    const root = copyFixture()
    setStructureEnabled("s", true, kv)
    await refreshStructure({ projectId: "s", root, projectPath: root }, { sqlite: kv, extractorOptions: { t } })
    const view = buildStructureView("s", NOW, { sqlite: kv, isChatActive: () => false })
    expect(view.units).toBeUndefined()
    expect("units" in view).toBe(false)
    expect(view.items.every((i) => !("unit" in i))).toBe(true)
    expect(view.items.some((i) => i.key === "endpoint:GET /api/v1/orders" || i.key.startsWith("endpoint:"))).toBe(true)
  })

  it("the map shows an unmatched unit-level call as a service node named after the unit", async () => {
    const { view } = await monoView()
    const m = buildMapModel(view, {
      v: 1, source: "extract", extractedAt: NOW, flows: [], apps: [], clientCalls: [], modules: [], truncated: false, warnings: [],
      edges: [{ id: "e", from: "endpoint:api/POST /orders", to: "unit:billing", relation: "calls", count: 1, evidence: [], confidence: "inexact" }],
    })
    expect(m.nodes.find((n) => n.key === "unit:billing")).toMatchObject({ kind: "service", label: "billing" })
  })
})

describe("old data reads as before", () => {
  it("a snapshot and a plan without units parse and merge exactly as they did", () => {
    const snap = codeSnapshotSchema.parse({
      v: 1, source: "main", root: "/r", extractedAt: NOW, durationMs: 1, filesScanned: 1, stacks: ["hono"], truncated: false, warnings: [],
      items: [{ key: "endpoint:GET /a", kind: "endpoint", name: "GET /a", method: "GET", path: "/a", evidence: [{ file: "a.ts", line: 1 }], confidence: "exact", origin: "extractor" }],
    })
    const plan = structurePlanSchema.parse({
      v: 1, rev: 1, approvedRev: 1, approvedAt: 1, updatedAt: 1, links: [],
      nodes: [{ key: "endpoint:GET /a", kind: "endpoint", name: "GET /a", method: "GET", path: "/a", summary: "", rev: 1, createdAt: 1, updatedAt: 1 }],
    })
    const view = mergeStructure({ plan, main: snap, overlays: [], reported: null, claims: null, now: NOW })
    expect(view.items).toHaveLength(1)
    expect(view.items[0]).toMatchObject({ key: "endpoint:GET /a", status: "live" })
    expect("units" in view).toBe(false)
    expect("unit" in view.items[0]!).toBe(false)
  })

  it("a plan card without a unit binds to the one scoped code item of that name; two units never mix", () => {
    const ev = [{ file: "a.ts", line: 1 }]
    const code = (unit: string): CodeSnapshot["items"][number] => ({ key: `table:${unit}/users`, kind: "table", name: "users", evidence: ev, confidence: "exact", origin: "extractor", unit })
    const planWith = (nodes: object[]) => structurePlanSchema.parse({ v: 1, rev: 1, approvedRev: null, approvedAt: null, updatedAt: 1, links: [], nodes })
    const node = (key: string, unit?: string) => ({ key, kind: "table", name: "users", summary: "", rev: 1, createdAt: 1, updatedAt: 1, ...(unit ? { unit } : {}) })
    const base = { overlays: [], reported: null, claims: null, now: NOW }
    const main = (items: CodeSnapshot["items"]): CodeSnapshot => ({ v: 1, source: "main", root: "/r", extractedAt: NOW, durationMs: 1, filesScanned: 1, stacks: ["drizzle"], truncated: false, warnings: [], items })
    const one = mergeStructure({ ...base, plan: planWith([node("table:users")]), main: main([code("api")]) })
    expect(one.items.filter((i) => i.key === "table:api/users")[0]).toMatchObject({ status: "live", planned: true, unit: "api" })
    const two = mergeStructure({ ...base, plan: planWith([node("table:users")]), main: main([code("api"), code("billing")]) })
    expect(two.items.find((i) => i.key === "table:users")?.status).toBe("draft")
    const scoped = mergeStructure({ ...base, plan: planWith([node("table:billing/users", "billing")]), main: main([code("api"), code("billing")]) })
    expect(scoped.items.find((i) => i.key === "table:billing/users")).toMatchObject({ status: "live", unit: "billing" })
    expect(scoped.items.find((i) => i.key === "table:api/users")?.status).toBe("found")
  })
})

describe("the draft declares its services", () => {
  const input = (over: object = {}) => ({ kind: "endpoint" as const, name: "health", method: "GET" as const, path: "/health", ...over })

  it("stores units and per-unit nodes with scoped keys; both /health cards survive", () => {
    const kv = memoryKv()
    const r = applyPlanOps("p", {
      mode: "propose",
      units: [{ name: "API", key: "api", dir: "services/api", runtime: "node" }, { name: "Billing", dir: "services/billing" }],
      nodes: [input({ unit: "api" }), input({ unit: "billing" }), { kind: "table", name: "users", unit: "billing" }],
    }, kv, NOW)
    expect(r.added).toBe(3)
    expect(r.units).toBe(2)
    expect(r.keys).toMatchObject({ "GET /health": "endpoint:billing/GET /health" })
    const plan = loadPlan("p", kv)!
    expect(plan.nodes.map((n) => [n.key, n.unit])).toEqual([["endpoint:api/GET /health", "api"], ["endpoint:billing/GET /health", "billing"], ["table:billing/users", "billing"]])
    expect(plan.units?.map((u) => [u.key, u.source, u.recognised])).toEqual([["api", "plan", false], ["billing", "plan", false]])
    expect(() => unitSchema.parse(plan.units![0])).not.toThrow()
  })

  it("plan-only units show up in the view, with their cards counted; links between units resolve", () => {
    const kv = memoryKv()
    setStructureEnabled("p", true, kv)
    applyPlanOps("p", {
      mode: "propose",
      units: [{ name: "api" }, { name: "billing" }],
      nodes: [input({ unit: "api" }), { kind: "endpoint", name: "charge", method: "POST", path: "/charges", unit: "billing" }],
      links: [{ from: "api/GET /health", to: "billing/POST /charges", relation: "calls" }, { from: "unit:api", to: "unit:billing", relation: "references" }],
    }, kv, NOW)
    const view = buildStructureView("p", NOW, { sqlite: kv, isChatActive: () => false })
    expect(view.units?.map((u) => u.key)).toEqual(["api", "billing"])
    expect(view.units![0]!.counts.endpoints).toBe(1)
    expect(view.units![0]!.links).toEqual([{ to: "billing", relation: "calls", count: 1, likely: false }, { to: "billing", relation: "references", count: 1, likely: false }])
    const links = view.items.filter((i) => i.kind === "link")
    expect(links).toHaveLength(2)
    expect(links.every((l) => l.dangling === undefined && l.unit === "api")).toBe(true)
  })

  it("a card that names an undeclared unit gets a stub unit; an unknown unit: link is dropped with a warning", () => {
    const kv = memoryKv()
    const r = applyPlanOps("p", { mode: "propose", nodes: [input({ unit: "Ledger" })], links: [{ from: "unit:ghost", to: "GET /health", relation: "calls" }] }, kv, NOW)
    expect(loadPlan("p", kv)!.units?.map((u) => u.key)).toEqual(["ledger"])
    expect(r.warnings.join(" ")).toContain("unit:ghost")
  })

  it("propose_plan accepts units through the tool, and report_code_items scopes an item by its unit", async () => {
    const kv = memoryKv()
    setStructureEnabled("p", true, kv)
    const deps = { sqlite: kv, enabled: true, now: () => NOW, isChatActive: () => false, resolveRoot: () => ({ projectId: "p", root: copyMonorepo(), projectPath: "/x" }) }
    const planned = await runStructureTool({ action: "propose_plan", units: [{ name: "Reports", dir: "services/reports", runtime: "python" }] }, { chatId: "c" }, "orchestrator", deps)
    expect(planned).toMatchObject({ ok: true, units: 1 })
    const reported = await runStructureTool({
      action: "report_code_items",
      items: [{ kind: "endpoint", name: "reports", method: "GET", path: "/reports", unit: "reports", evidence: [{ file: "services/reports/app/main.py", line: 6 }] }],
    }, { chatId: "c" }, "task", deps)
    expect(reported).toMatchObject({ ok: true, accepted: 1 })
    const got = await runStructureTool({ action: "get", filter: { unit: "reports" } }, { chatId: "c" }, "task", deps)
    const items = (got as unknown as { items: { key: string; unit?: string }[] }).items
    expect(items.map((i) => [i.key, i.unit])).toEqual([["endpoint:reports/GET /reports", "reports"]])
    expect((got as unknown as { units: { key: string }[] }).units.map((u) => u.key)).toEqual(["reports"])
  })
})

describe("draft mode: existing code is not a plan", () => {
  const snap = (over: Partial<CodeSnapshot>): CodeSnapshot => ({ v: 1, source: "main", root: "/r", extractedAt: NOW, durationMs: 1, filesScanned: 0, stacks: [], truncated: false, warnings: [], items: [], ...over })
  it("plans when there is no code or the extractor read it", () => {
    expect(draftModeOf(null)).toBe("plan")
    expect(draftModeOf(snap({}))).toBe("plan")
    expect(draftModeOf(snap({ filesScanned: 40, stacks: ["hono"], items: [snap({}) as never] }))).toBe("plan")
  })
  it("describes when code exists but nothing was recognised or extracted", () => {
    expect(draftModeOf(snap({ filesScanned: 1758 }))).toBe("describe")
    expect(draftModeOf(snap({ seen: ["flask"] }))).toBe("describe")
    expect(draftModeOf(snap({ filesScanned: 3, stacks: ["hono"], items: [] }))).toBe("describe")
  })
})
