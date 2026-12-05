import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import type { Flow, FlowStep } from "../../../../shared/structure"
import { extractStructure } from "../extract"
import { allSteps, copyFixture, extractFixture, extractMem, FLOW_SCHEMA } from "./helpers"

/** A flow as nested tuples, ids and evidence left out: `kind label {facts}` with children. */
type Shape = [string, ...(Shape | Record<string, unknown> | string)[]]
function shape(steps: readonly FlowStep[]): Shape[] {
  return steps.map((s) => {
    const facts: Record<string, unknown> =
      s.kind === "db" ? { op: s.op, tables: s.tables, ...(s.where ? { where: s.where } : {}), ...(s.columns ? { columns: s.columns } : {}), ...(s.joins ? { joins: s.joins } : {}) }
      : s.kind === "middleware" ? { role: s.role, ...(s.args ? { args: s.args } : {}) }
      : s.kind === "input" ? { place: s.place, schemaRef: s.schemaRef }
      : s.kind === "respond" ? { statuses: s.statuses }
      : s.kind === "external" ? { service: s.service, httpMethod: s.httpMethod, urlTemplate: s.urlTemplate, hostKnown: s.hostKnown }
      : s.kind === "branch" ? { cond: s.cond, ...(s.exit ? { exit: s.exit } : {}) }
      : s.kind === "call" ? { file: s.file, ...(s.recursive ? { recursive: true } : {}) }
      : {}
    const kids = s.kind === "call" || s.kind === "tx" ? shape(s.steps) : s.kind === "branch" ? [...shape(s.then), ...(s.else ? [["else", ...shape(s.else)] as Shape] : [])] : []
    return [s.kind === "call" ? `call ${s.fn}` : s.kind, facts, ...kids] as Shape
  })
}

describe("golden: shop", () => {
  it("POST /api/v1/orders", async () => {
    const { logic } = await extractFixture().result
    const flow = logic.flows.find((f) => f.key === "endpoint:POST /api/v1/orders")!
    expect(shape(flow.steps)).toEqual([
      ["middleware", { role: "other" }],
      ["input", { place: "body", schemaRef: "OrderSubmitRequestSchema" }],
      ["call submitOrder", { file: "apps/api/src/services/orders.ts" },
        ["tx", {},
          ["db", { op: "select", tables: ["table:products"], where: ["id"] }],
          ["db", { op: "insert", tables: ["table:orders"], columns: ["id", "number", "status", "customerId"] }],
          ["db", { op: "insert", tables: ["table:orderitems"] }]],
        ["call chargeCard", { file: "apps/api/src/services/payments.ts" },
          ["external", { service: "service:api-payments-example", httpMethod: "POST", urlTemplate: "https://api.payments.example/v1/charges", hostKnown: true }]]],
      ["respond", { statuses: [201, 200] }],
    ])
    expect(flow.outcomes.map((o) => [o.status, o.error])).toEqual([[201, false], [200, false]])
    expect(flow.inexact).toBe(false)
    expect(flow.truncated).toBe(false)
    expect(flow.steps[0]).toMatchObject({ name: "authenticate", exits: [{ status: null, errorKind: "unknown", message: "unauthorized" }] })
  })

  it("the flow's tables equal the stage-1 link set of the endpoint", async () => {
    const { logic, items } = await extractFixture().result
    for (const flow of logic.flows) {
      if (flow.entry.kind !== "endpoint") continue
      const key = flow.entry.endpoint
      const fromFlow = new Set<string>()
      for (const s of allSteps(flow.steps)) {
        if (s.kind === "db") for (const t of [...s.tables, ...(s.joins ?? [])]) fromFlow.add(`${s.op === "select" || s.op === "query" ? "reads" : "writes"}>${t}`)
        if (s.kind === "external") fromFlow.add(`calls>${s.service}`)
      }
      const fromLinks = new Set(items.filter((i) => i.kind === "link" && i.details?.from === key && ["reads", "writes", "calls"].includes(i.details.relation ?? "")).map((i) => `${i.details!.relation}>${i.details!.to}`))
      // a table both read and written shows once per relation in the links and flows alike
      expect([...fromFlow].sort(), key).toEqual([...fromLinks].sort())
    }
  })

  it("POST /orders/:id/reserve: staffOnly resolves through requireRole('admin','manager')", async () => {
    const { logic } = await extractFixture().result
    const flow = logic.flows.find((f) => f.key === "endpoint:POST /api/v1/orders/{}/reserve")!
    expect(flow.steps[1]).toMatchObject({ kind: "middleware", name: "staffOnly", args: ["admin", "manager"], role: "other", exits: [{ status: null, errorKind: "unknown", message: "forbidden" }] })
  })

  it("GET /orders/:id", async () => {
    const { logic } = await extractFixture().result
    const flow = logic.flows.find((f) => f.key === "endpoint:GET /api/v1/orders/{}")!
    expect(shape(flow.steps).slice(1)).toEqual([
      ["input", { place: "params", schemaRef: "IdSchema" }],
      ["call getOrder", { file: "apps/api/src/services/orders.ts" }, ["db", { op: "select", tables: ["table:orders"], where: ["id"] }]],
      ["respond", { statuses: [200] }],
    ])
  })

  it("the cycle is a recursive call; broken.ts warns and produces no flow, nothing throws", async () => {
    const { logic, warnings } = await extractFixture().result
    const flow = logic.flows.find((f) => f.key === "endpoint:GET /api/v1/health")!
    expect(shape(flow.steps)[0]).toEqual(["call ping", { file: "apps/api/src/services/cycle.ts" }, ["call pong", { file: "apps/api/src/services/cycle.ts" }, ["call ping", { file: "apps/api/src/services/cycle.ts", recursive: true }]]])
    expect(warnings.some((w) => w.includes("broken.ts"))).toBe(true)
    expect(logic.flows.some((f) => f.key.includes("broken"))).toBe(false)
  })

  it("the map edges of POST /orders", async () => {
    const { logic } = await extractFixture().result
    const e = (from: string, relation: string, to: string) => logic.edges.some((x) => x.from === from && x.relation === relation && x.to === to)
    const O = "module:apps/api/src/services/orders"
    expect(e("endpoint:POST /api/v1/orders", "calls", O)).toBe(true)
    expect(e(O, "reads", "table:products")).toBe(true)
    expect(e(O, "writes", "table:orders")).toBe(true)
    expect(e(O, "writes", "table:orderitems")).toBe(true)
    expect(e(O, "calls", "module:apps/api/src/services/payments")).toBe(true)
    expect(e("module:apps/api/src/services/payments", "calls", "service:api-payments-example")).toBe(true)
  })

  it("every flow validates against the schema and ids are unique per flow", async () => {
    const { logic } = await extractFixture().result
    const { logicSnapshotSchema } = await import("../../../../shared/structure")
    expect(logicSnapshotSchema.safeParse(logic).success).toBe(true)
    for (const f of logic.flows) {
      const ids = allSteps(f.steps).map((s) => s.id)
      expect(new Set(ids).size, f.key).toBe(ids.length)
    }
  })

  it("two runs give byte-identical logic snapshots", async () => {
    const run = async () => JSON.stringify((await extractStructure({ root: copyFixture(), now: () => 1 })).logic)
    expect(await run()).toBe(await run())
  })
})

describe("flow: ids and safety", () => {
  const files = (pad: string) => ({
    "schema.ts": FLOW_SCHEMA,
    "svc.ts": `${pad}import { items } from './schema'\nexport async function save(db: any) { await db.insert(items).values({ id: 'a' }); await db.insert(items).values({ id: 'b' }) }`,
    "routes.ts": `${pad}import { Hono } from 'hono'\nimport { save } from './svc'\nexport const r = new Hono()\nr.post('/x', async (c) => { await save(db); return c.json({}) })`,
  })
  const ids = (flow: Flow | undefined) => allSteps(flow?.steps).map((s) => `${s.kind}:${s.id}`)

  it("a step id survives edits above it; the same call site gives distinct ids per ordinal", async () => {
    const a = await extractMem(files(""))
    const b = await extractMem(files("// a comment\n// another\n\n\n"))
    expect(ids(b.logic.flows[0])).toEqual(ids(a.logic.flows[0]))
    const dbIds = allSteps(a.logic.flows[0]?.steps).filter((s) => s.kind === "db").map((s) => s.id)
    expect(dbIds).toHaveLength(2)
    expect(dbIds[0]).not.toBe(dbIds[1])
  })

  it("never executes project code: a module that throws or writes a file at the top level has no effect", async () => {
    const dir = mkdtempSync(join(tmpdir(), "structure-noexec-"))
    const marker = join(dir, "written.txt")
    const result = await extractMem({
      ...files(""),
      "evil.ts": `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker)}, 'x')\nthrow new Error('top level ran')\nexport const evil = 1`,
    })
    expect(result.logic.flows).toHaveLength(1)
    expect(existsSync(marker)).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })
})

