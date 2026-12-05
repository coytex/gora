import { beforeEach, describe, expect, it, vi } from "vitest"
import * as store from "../kv-store"
import type { RefreshInput, RefreshResult } from "../refresh"
import { runStructureTool, type StructureToolDeps } from "../tool-run"
import { copyFixture } from "./helpers"
import { memoryKv, type MemoryKv } from "./memory-kv"

const PROJECT = "projT"
const NOW = 1_800_000_000_000
let kv: MemoryKv
let root: string
const ctx = { chatId: "chatA" }

const deps = (over: Partial<StructureToolDeps> = {}): StructureToolDeps => ({
  sqlite: kv,
  enabled: true,
  now: () => NOW,
  isChatActive: () => true,
  resolveRoot: () => ({ projectId: PROJECT, root, projectPath: root }),
  ...over,
})
const run = (args: unknown, role: "orchestrator" | "task" = "orchestrator", d = deps()) => runStructureTool(args, ctx, role, d)
type Item = { key: string; status: string; kind: string; name: string; path?: string; evidenceFirst?: string }
const items = (r: Record<string, unknown>) => r.items as Item[]

beforeEach(() => {
  kv = memoryKv()
  store.setStructureEnabled(PROJECT, true, kv)
  root = copyFixture()
})

describe("structure tool: guards", () => {
  it("disabled toggle gives ok:false and writes nothing", async () => {
    const r = await run({ action: "propose_plan", nodes: [{ kind: "table", name: "t" }] }, "orchestrator", deps({ enabled: false }))
    expect(r.ok).toBe(false)
    expect(store.loadPlan(PROJECT, kv)).toBeNull()
  })

  it("the toggle read from the store is honoured when no override is given", async () => {
    store.setStructureEnabled(PROJECT, false, kv)
    const d = deps({ enabled: undefined })
    expect((await run({ action: "get" }, "orchestrator", d)).ok).toBe(false)
    store.setStructureEnabled(PROJECT, true, kv)
    expect((await run({ action: "get" }, "orchestrator", d)).ok).toBe(true)
  })

  it("a task agent cannot propose or update the plan", async () => {
    for (const action of ["propose_plan", "update_plan"]) {
      const r = await run({ action, nodes: [{ kind: "table", name: "t" }] }, "task")
      expect(r.ok, action).toBe(false)
    }
    expect(store.loadPlan(PROJECT, kv)).toBeNull()
  })

  it("rejects an unknown action and bad arguments without throwing", async () => {
    expect((await run({ action: "approve" })).ok).toBe(false)
    expect((await run({ action: "propose_plan", nodes: [{ kind: "endpoint", name: "x" }] })).ok).toBe(false)
    expect((await run({})).ok).toBe(false)
    expect((await run(null)).ok).toBe(false)
  })

  it("a chat without a project gives ok:false", async () => {
    const r = await run({ action: "get" }, "orchestrator", deps({ resolveRoot: () => null }))
    expect(r.ok).toBe(false)
  })

  it("missing arguments for the action give ok:false", async () => {
    expect((await run({ action: "propose_plan" })).ok).toBe(false)
    expect((await run({ action: "claim" })).ok).toBe(false)
    expect((await run({ action: "report_code_items" })).ok).toBe(false)
  })
})

describe("structure tool: plan round trip", () => {
  const nodes = [
    { kind: "endpoint", name: "list orders", method: "GET", path: "/orders", summary: "List orders" },
    { kind: "table", name: "orders", summary: "Orders" },
    { kind: "service", name: "mail" },
  ]

  it("propose_plan then get", async () => {
    const p = await run({ action: "propose_plan", nodes, links: [{ from: "GET /orders", to: "orders", relation: "reads" }] })
    expect(p.ok).toBe(true)
    expect(p.added).toBeGreaterThanOrEqual(3)
    expect(String(p.note)).toContain("Схема")
    const g = await run({ action: "get" })
    expect(g.ok).toBe(true)
    expect(items(g).filter((i) => i.kind !== "link").map((i) => i.key).sort()).toEqual(["endpoint:GET /orders", "service:mail", "table:orders"])
    expect(items(g).every((i) => i.status === "draft")).toBe(true)
    expect(items(g).some((i) => i.kind === "link")).toBe(true)
    expect(g.counts).toMatchObject({ draft: 4 })
    expect(g.plan).toMatchObject({ exists: true })
    expect((g.plan as { pendingCount: number }).pendingCount).toBeGreaterThanOrEqual(3)
  })

  it("get filters by status, kind and search", async () => {
    await run({ action: "propose_plan", nodes })
    expect(items(await run({ action: "get", filter: { kind: ["table"] } })).map((i) => i.key)).toEqual(["table:orders"])
    expect(items(await run({ action: "get", filter: { status: ["live"] } }))).toEqual([])
    expect(items(await run({ action: "get", filter: { search: "MAIL" } })).map((i) => i.key)).toEqual(["service:mail"])
  })

  it("get caps the list at 150 and says it truncated", async () => {
    const many = Array.from({ length: 160 }, (_, i) => ({ kind: "table", name: `t${i}` }))
    await run({ action: "propose_plan", nodes: many.slice(0, 80) })
    await run({ action: "propose_plan", nodes: many.slice(80) })
    const g = await run({ action: "get" })
    expect(items(g)).toHaveLength(150)
    expect(g.truncated).toBe(true)
    expect(g.total).toBe(160)
  })

  it("update_plan changes a card and removes another", async () => {
    await run({ action: "propose_plan", nodes })
    const u = await run({ action: "update_plan", nodes: [{ kind: "table", name: "orders", summary: "Changed" }], remove: ["service:mail"] })
    expect(u.ok).toBe(true)
    expect(u.updated).toBe(1)
    expect(u.removed).toBe(1)
    const plan = store.loadPlan(PROJECT, kv)!
    expect(plan.nodes.find((n) => n.key === "table:orders")!.summary).toBe("Changed")
    expect(plan.nodes.some((n) => n.key === "service:mail")).toBe(false)
  })

  it("an unresolvable link is dropped with a warning in the result", async () => {
    const p = await run({ action: "propose_plan", nodes, links: [{ from: "ghost", to: "orders", relation: "reads" }] })
    expect(p.ok).toBe(true)
    expect((p.warnings as string[]).length).toBeGreaterThan(0)
  })

  it("exposes no approve path: the plan stays unapproved", async () => {
    await run({ action: "propose_plan", nodes })
    expect(store.loadPlan(PROJECT, kv)!.approvedRev).toBeNull()
  })
})

describe("structure tool: report_code_items", () => {
  it("accepts verified evidence, forces likely/agent, and the card shows as found next to a plan", async () => {
    await run({ action: "propose_plan", nodes: [{ kind: "table", name: "unrelated" }] })
    const r = await run({
      action: "report_code_items",
      items: [{ kind: "queue", name: "jobs", evidence: [{ file: "apps/api/src/app.ts", line: 3 }], confidence: 0.2 }],
    })
    expect(r.ok).toBe(true)
    expect(r.accepted).toBe(1)
    const saved = store.loadReported(PROJECT, kv)!.items[0]!
    expect(saved).toMatchObject({ key: "queue:jobs", confidence: "likely", origin: "agent" })
    const g = await run({ action: "get" })
    expect(items(g).find((i) => i.key === "queue:jobs")).toMatchObject({ status: "found", evidenceFirst: "apps/api/src/app.ts:3" })
  })

  it("without a plan a reported card shows as live", async () => {
    await run({ action: "report_code_items", items: [{ kind: "queue", name: "jobs", evidence: [{ file: "apps/api/src/app.ts", line: 3 }] }] })
    expect(items(await run({ action: "get" })).find((i) => i.key === "queue:jobs")).toMatchObject({ status: "live" })
  })

  it("drops bad evidence with reasons and keeps the good one", async () => {
    const r = await run({
      action: "report_code_items",
      items: [{ kind: "queue", name: "jobs", evidence: [{ file: "apps/api/src/app.ts", line: 3 }, { file: "apps/api/src/missing.ts", line: 1 }, { file: "../x.ts", line: 1 }] }],
    })
    expect(r.ok).toBe(true)
    expect((r.warnings as string[]).length).toBeGreaterThanOrEqual(2)
    expect(store.loadReported(PROJECT, kv)!.items[0]!.evidence).toEqual([{ file: "apps/api/src/app.ts", line: 3 }])
  })

  it("rejects an item whose evidence all fails", async () => {
    const r = await run({
      action: "report_code_items",
      items: [{ kind: "queue", name: "ghost", evidence: [{ file: "nope.ts", line: 1 }] }],
    })
    expect(r.accepted).toBe(0)
    expect(r.rejected).toBe(1)
    expect(store.loadReported(PROJECT, kv)).toBeNull()
  })

  it("accepts a reported link between known nodes and rejects an unknown end", async () => {
    await run({ action: "propose_plan", nodes: [{ kind: "table", name: "orders" }, { kind: "service", name: "mail" }] })
    const r = await run({
      action: "report_code_items",
      reportedLinks: [
        { from: "mail", to: "orders", relation: "reads", evidence: [{ file: "apps/api/src/app.ts", line: 3 }] },
        { from: "ghost", to: "orders", relation: "reads", evidence: [{ file: "apps/api/src/app.ts", line: 3 }] },
      ],
    })
    expect(r.links).toBe(1)
    expect(r.rejected).toBe(1)
  })

  it("is available to a task agent", async () => {
    const r = await run({ action: "report_code_items", items: [{ kind: "queue", name: "jobs", evidence: [{ file: "apps/api/src/app.ts", line: 1 }] }] }, "task")
    expect(r.ok).toBe(true)
  })
})

describe("structure tool: claim and release", () => {
  it("a claim turns a planned card in_work; release without keys frees all of this chat's claims", async () => {
    await run({ action: "propose_plan", nodes: [{ kind: "table", name: "orders" }, { kind: "table", name: "users" }] })
    const c = await run({ action: "claim", keys: ["orders", "table:users"], note: "building" }, "task")
    expect(c.ok).toBe(true)
    expect(items(await run({ action: "get" })).map((i) => i.status)).toEqual(["in_work", "in_work"])
    const rel = await run({ action: "release" }, "task")
    expect(rel.ok).toBe(true)
    expect(items(await run({ action: "get" })).map((i) => i.status)).toEqual(["draft", "draft"])
  })

  it("release with named keys frees only those", async () => {
    await run({ action: "propose_plan", nodes: [{ kind: "table", name: "orders" }, { kind: "table", name: "users" }] })
    await run({ action: "claim", keys: ["table:orders", "table:users"] })
    await run({ action: "release", keys: ["table:orders"] })
    const byKey = Object.fromEntries(items(await run({ action: "get" })).map((i) => [i.key, i.status]))
    expect(byKey).toEqual({ "table:orders": "draft", "table:users": "in_work" })
  })

  it("claims of an inactive chat do not count", async () => {
    await run({ action: "propose_plan", nodes: [{ kind: "table", name: "orders" }] })
    await run({ action: "claim", keys: ["table:orders"] })
    const g = await run({ action: "get" }, "orchestrator", deps({ isChatActive: () => false }))
    expect(items(g)[0]!.status).toBe("draft")
  })
})

describe("structure tool: refresh", () => {
  it("calls the injected refresh with the chat's folders and passes the result through", async () => {
    const refresh = vi.fn(async (_input: RefreshInput): Promise<RefreshResult> => ({
      ok: true as const, source: "main", extractedAt: NOW, counts: { endpoints: 1, tables: 2, services: 0, queues: 0, links: 3, flows: 0, apps: 0, clientCalls: 0 }, warnings: [], truncated: false, stacks: ["drizzle"],
    }))
    const r = await run({ action: "refresh" }, "task", deps({ refresh }))
    expect(r).toMatchObject({ ok: true, source: "main", counts: { tables: 2 } })
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(refresh.mock.calls[0]![0]).toMatchObject({ projectId: PROJECT, root, projectPath: root, chatId: "chatA" })
  })

  it("an extractor failure comes back as ok:false with its code", async () => {
    const refresh = vi.fn(async (_input: RefreshInput): Promise<RefreshResult> => ({ ok: false as const, code: "EXTRACTOR_UNAVAILABLE" as const, error: "no typescript" }))
    const r = await run({ action: "refresh" }, "orchestrator", deps({ refresh }))
    expect(r).toMatchObject({ ok: false, code: "EXTRACTOR_UNAVAILABLE" })
  })

  it("a throwing refresh is contained", async () => {
    const r = await run({ action: "refresh" }, "orchestrator", deps({ refresh: async () => { throw new Error("boom") } }))
    expect(r.ok).toBe(false)
  })
})
