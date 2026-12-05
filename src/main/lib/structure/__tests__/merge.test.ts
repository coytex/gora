import { describe, expect, it } from "vitest"
import {
  STRUCTURE_LIMITS,
  keyOfNode,
  linkKey,
  type ClaimsState,
  type CodeItem,
  type CodeSnapshot,
  type Field,
  type LinkRelation,
  type ReportedState,
  type StoredPlanLink,
  type StoredPlanNode,
  type StructureDetails,
  type StructureNodeKind,
  type StructurePlan,
} from "../../../../shared/structure"
import { resourceLabels } from "../../../../shared/structure"
import { assignResources, compareDetails, matchPlanToCode, mergeStructure, type MergeInput } from "../merge"

const NOW = 1_800_000_000_000

interface NodeSpec {
  kind: StructureNodeKind
  name: string
  method?: StoredPlanNode["method"]
  path?: string
  details?: StructureDetails
  boundTo?: string
  rev?: number
  resource?: string
  summary?: string
}

const pn = (o: NodeSpec): StoredPlanNode => ({
  key: keyOfNode(o),
  kind: o.kind,
  name: o.name,
  method: o.method,
  path: o.path,
  summary: o.summary ?? "",
  resource: o.resource,
  details: o.details,
  boundTo: o.boundTo,
  rev: o.rev ?? 1,
  createdAt: 1,
  updatedAt: 1,
})

const pl = (from: string, relation: LinkRelation, to: string, rev = 1): StoredPlanLink => ({
  key: linkKey(from, relation, to),
  from,
  to,
  relation,
  summary: "",
  rev,
  createdAt: 1,
})

const mkPlan = (nodes: StoredPlanNode[], links: StoredPlanLink[] = [], approvedRev: number | null = null): StructurePlan => ({
  v: 1,
  rev: Math.max(1, ...nodes.map((n) => n.rev), ...links.map((l) => l.rev)),
  approvedRev,
  approvedAt: approvedRev == null ? null : NOW,
  nodes,
  links,
  updatedAt: NOW,
})

const ci = (o: NodeSpec & { file?: string; line?: number; confidence?: CodeItem["confidence"]; origin?: CodeItem["origin"] }): CodeItem => ({
  key: keyOfNode(o),
  kind: o.kind,
  name: o.name,
  method: o.method,
  path: o.path,
  summary: o.summary,
  evidence: [{ file: o.file ?? "src/a.ts", line: o.line ?? 1 }],
  confidence: o.confidence ?? "exact",
  origin: o.origin ?? "extractor",
  details: o.details,
})

const cl = (from: string, relation: LinkRelation, to: string): CodeItem => ({
  key: linkKey(from, relation, to),
  kind: "link",
  name: `${from} ${relation} ${to}`,
  evidence: [{ file: "src/svc.ts", line: 3 }],
  confidence: "exact",
  origin: "extractor",
  details: { from, to, relation },
})

const snap = (items: CodeItem[], extractedAt = NOW, source = "main", warnings: string[] = []): CodeSnapshot => ({
  v: 1,
  source,
  root: "/p",
  extractedAt,
  durationMs: 5,
  filesScanned: 3,
  stacks: ["hono"],
  truncated: false,
  warnings,
  items,
})

const claims = (...keys: string[]): ClaimsState => ({ v: 1, claims: keys.map((key) => ({ key, chatId: "c1", at: NOW })) })
const reported = (items: CodeItem[]): ReportedState => ({ v: 1, items, updatedAt: NOW })

const merge = (o: Partial<MergeInput>) =>
  mergeStructure({ plan: null, main: null, overlays: [], reported: null, claims: null, now: NOW, ...o })

const get = (view: ReturnType<typeof merge>, key: string) => {
  const it = view.items.find((i) => i.key === key)
  if (!it) throw new Error(`no item ${key}; have ${view.items.map((i) => i.key).join(", ")}`)
  return it
}

const f = (name: string, type: string, extra: Partial<Field> = {}): Field => ({ name, type, ...extra })
const cols = (...fields: Field[]): StructureDetails => ({ columns: fields })
const bodyIn = (...fields: Field[]): StructureDetails => ({ inputs: [{ in: "body", fields }] })

const ORDERS = keyOfNode({ kind: "table", name: "orders" })
const USERS = keyOfNode({ kind: "table", name: "users" })
const GET_ORDERS = keyOfNode({ kind: "endpoint", name: "x", method: "GET", path: "/orders" })

describe("node statuses", () => {
  it("plan only is draft", () => {
    const v = merge({ plan: mkPlan([pn({ kind: "table", name: "orders" })]) })
    const it = get(v, ORDERS)
    expect(it.status).toBe("draft")
    expect(it.planned).toBe(true)
    expect(it.inCode).toBe(false)
    expect(it.likely).toBe(false)
    expect(it.editable).toBe(false)
  })

  it("plan plus claim is in_work", () => {
    const v = merge({ plan: mkPlan([pn({ kind: "table", name: "orders" })]), claims: claims(ORDERS) })
    expect(get(v, ORDERS).status).toBe("in_work")
  })

  it("plan plus overlay snapshot is in_work", () => {
    const v = merge({
      plan: mkPlan([pn({ kind: "table", name: "orders" })]),
      main: snap([]),
      overlays: [snap([ci({ kind: "table", name: "orders" })], NOW, "wt:c1")],
    })
    expect(get(v, ORDERS).status).toBe("in_work")
  })

  it("an overlay never creates found or live on its own", () => {
    const v = merge({ main: snap([]), overlays: [snap([ci({ kind: "table", name: "orders" })], NOW, "wt:c1")] })
    expect(v.items.find((i) => i.key === ORDERS)).toBeUndefined()
  })

  it("plan plus code without a diff is live", () => {
    const v = merge({
      plan: mkPlan([pn({ kind: "table", name: "orders", details: cols(f("id", "uuid"), f("status", "text")) })]),
      main: snap([ci({ kind: "table", name: "orders", details: cols(f("id", "uuid"), f("status", "enum")) })]),
    })
    const it = get(v, ORDERS)
    expect(it.status).toBe("live")
    expect(it.planned).toBe(true)
    expect(it.inCode).toBe(true)
    expect(it.diff.filter((d) => d.kind !== "extra_in_code")).toEqual([])
  })

  it("a plan field missing in code is diverged with a missing_in_code diff", () => {
    const v = merge({
      plan: mkPlan([pn({ kind: "table", name: "orders", details: cols(f("id", "uuid"), f("ghost", "text")) })]),
      main: snap([ci({ kind: "table", name: "orders", details: cols(f("id", "uuid")) })]),
    })
    const it = get(v, ORDERS)
    expect(it.status).toBe("diverged")
    expect(it.diff).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "missing_in_code", field: expect.stringContaining("ghost") })]))
  })

  it("a type mismatch (text vs integer) is diverged", () => {
    const v = merge({
      plan: mkPlan([pn({ kind: "table", name: "orders", details: cols(f("number", "text")) })]),
      main: snap([ci({ kind: "table", name: "orders", details: cols(f("number", "integer")) })]),
    })
    const it = get(v, ORDERS)
    expect(it.status).toBe("diverged")
    expect(it.diff).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "type_mismatch", field: expect.stringContaining("number") })]))
  })

  it("the same type family is not a mismatch (varchar vs text, bigint vs integer)", () => {
    const v = merge({
      plan: mkPlan([pn({ kind: "table", name: "orders", details: cols(f("a", "varchar"), f("b", "bigint")) })]),
      main: snap([ci({ kind: "table", name: "orders", details: cols(f("a", "text"), f("b", "integer")) })]),
    })
    expect(get(v, ORDERS).status).toBe("live")
  })

  it("an unknown plan type matches anything", () => {
    const v = merge({
      plan: mkPlan([pn({ kind: "table", name: "orders", details: cols(f("a", "unknown")) })]),
      main: snap([ci({ kind: "table", name: "orders", details: cols(f("a", "integer")) })]),
    })
    expect(get(v, ORDERS).status).toBe("live")
  })

  it("field names compare ignoring case, underscores and hyphens", () => {
    const v = merge({
      plan: mkPlan([pn({ kind: "table", name: "orders", details: cols(f("createdAt", "timestamp")) })]),
      main: snap([ci({ kind: "table", name: "orders", details: cols(f("created_at", "timestamp")) })]),
    })
    expect(get(v, ORDERS).status).toBe("live")
  })

  it("a plan with fewer fields than code is live with an informational extra_in_code", () => {
    const v = merge({
      plan: mkPlan([pn({ kind: "table", name: "orders", details: cols(f("id", "uuid")) })]),
      main: snap([ci({ kind: "table", name: "orders", details: cols(f("id", "uuid"), f("bonus", "text")) })]),
    })
    const it = get(v, ORDERS)
    expect(it.status).toBe("live")
    expect(it.diff).toEqual([expect.objectContaining({ kind: "extra_in_code", field: expect.stringContaining("bonus") })])
  })

  it("code only is live when the project has no plan", () => {
    const v = merge({ main: snap([ci({ kind: "table", name: "orders" })]) })
    expect(get(v, ORDERS).status).toBe("live")
    // an empty plan is no plan either
    expect(get(merge({ plan: mkPlan([]), main: snap([ci({ kind: "table", name: "orders" })]) }), ORDERS).status).toBe("live")
  })

  it("code only is found when a plan exists and does not list it", () => {
    const v = merge({ plan: mkPlan([pn({ kind: "table", name: "unrelated" })]), main: snap([ci({ kind: "table", name: "orders" })]) })
    const it = get(v, ORDERS)
    expect(it.status).toBe("found")
    expect(it.planned).toBe(false)
    expect(it.planState).toBeNull()
    expect(it.evidence[0]).toMatchObject({ file: "src/a.ts", line: 1 })
  })

  it("code only plus a claim is in_work", () => {
    const v = merge({ main: snap([ci({ kind: "table", name: "orders" })]), claims: claims(ORDERS) })
    expect(get(v, ORDERS).status).toBe("in_work")
  })

  it("reported-only code is live and likely without a plan", () => {
    const v = merge({
      main: snap([]),
      reported: reported([ci({ kind: "queue", name: "jobs", confidence: "likely", origin: "agent" })]),
    })
    expect(get(v, "queue:jobs").status).toBe("live")
  })

  it("reported-only code is found and likely next to a plan", () => {
    const v = merge({
      plan: mkPlan([pn({ kind: "table", name: "unrelated" })]),
      main: snap([]),
      reported: reported([ci({ kind: "queue", name: "jobs", confidence: "likely", origin: "agent" })]),
    })
    const it = get(v, "queue:jobs")
    expect(it.status).toBe("found")
    expect(it.likely).toBe(true)
  })

  it("an extractor item beats a reported item with the same key", () => {
    const v = merge({
      main: snap([ci({ kind: "table", name: "orders", file: "src/real.ts", line: 9, summary: "from code" })]),
      reported: reported([ci({ kind: "table", name: "orders", file: "src/claimed.ts", line: 2, confidence: "likely", origin: "agent" })]),
    })
    const it = get(v, ORDERS)
    expect(v.items.filter((i) => i.key === ORDERS)).toHaveLength(1)
    expect(it.likely).toBe(false)
    expect(it.evidence.map((e) => e.file)).toEqual(["src/real.ts"])
  })

  it("a claim on a live item makes it in_work and keeps the diff", () => {
    const v = merge({
      plan: mkPlan([pn({ kind: "table", name: "orders", details: cols(f("ghost", "text")) })]),
      main: snap([ci({ kind: "table", name: "orders", details: cols(f("id", "uuid")) })]),
      claims: claims(ORDERS),
    })
    const it = get(v, ORDERS)
    expect(it.status).toBe("in_work")
    expect(it.diff.some((d) => d.kind === "missing_in_code")).toBe(true)
  })

  it("endpoint inputs and output statuses are compared", () => {
    const planned = pn({
      kind: "endpoint",
      name: "x",
      method: "POST",
      path: "/orders",
      details: { ...bodyIn(f("id", "uuid"), f("ghost", "string")), outputs: [{ status: 201 }, { status: 409 }] },
    })
    const code = ci({
      kind: "endpoint",
      name: "x",
      method: "POST",
      path: "/orders",
      details: { ...bodyIn(f("id", "uuid")), outputs: [{ status: 200 }, { status: 201 }] },
    })
    const v = merge({ plan: mkPlan([planned]), main: snap([code]) })
    const it = get(v, planned.key)
    expect(it.status).toBe("diverged")
    const missing = it.diff.filter((d) => d.kind === "missing_in_code").map((d) => d.field)
    expect(missing.some((m) => m.includes("ghost"))).toBe(true)
    expect(missing.some((m) => m.includes("409"))).toBe(true)
  })

  it("an inexact plan input produces no missing_in_code", () => {
    const d = compareDetails(
      "endpoint",
      { inputs: [{ in: "body", inexact: true, fields: [f("ghost", "string")] }] },
      { inputs: [{ in: "body", fields: [f("id", "string")] }] },
    )
    expect(d.filter((e) => e.kind === "missing_in_code")).toEqual([])
  })
})

describe("matching plan to code", () => {
  it("suffix matching: plan /orders against code /api/v1/orders is live and shows the code path", () => {
    const v = merge({
      plan: mkPlan([pn({ kind: "endpoint", name: "x", method: "GET", path: "/orders" })]),
      main: snap([ci({ kind: "endpoint", name: "x", method: "GET", path: "/api/v1/orders" })]),
    })
    expect(v.items.filter((i) => i.kind === "endpoint")).toHaveLength(1)
    const it = v.items.find((i) => i.kind === "endpoint")!
    expect(it.status).toBe("live")
    expect(it.path).toBe("/api/v1/orders")
  })

  it("suffix matching with two candidates does not match", () => {
    const v = merge({
      plan: mkPlan([pn({ kind: "endpoint", name: "x", method: "GET", path: "/orders" })]),
      main: snap([
        ci({ kind: "endpoint", name: "x", method: "GET", path: "/api/v1/orders" }),
        ci({ kind: "endpoint", name: "x", method: "GET", path: "/v2/orders" }),
      ]),
    })
    const eps = v.items.filter((i) => i.kind === "endpoint")
    expect(eps).toHaveLength(3)
    expect(eps.filter((i) => i.status === "found")).toHaveLength(2)
    expect(get(v, GET_ORDERS).status).toBe("draft")
  })

  it("boundTo forces a match across a renamed path", () => {
    const codeItem = ci({ kind: "endpoint", name: "x", method: "GET", path: "/api/v1/purchases" })
    const planned = pn({ kind: "endpoint", name: "x", method: "GET", path: "/orders", boundTo: codeItem.key })
    const map = matchPlanToCode([planned], [codeItem])
    expect(map.get(planned.key)).toBe(codeItem.key)
    const v = merge({ plan: mkPlan([planned]), main: snap([codeItem]) })
    const eps = v.items.filter((i) => i.kind === "endpoint")
    expect(eps).toHaveLength(1)
    expect(eps[0]!.status).toBe("live")
  })

  it("table matching across naming styles", () => {
    const planned = pn({ kind: "table", name: "orderItems" })
    const codeItem = ci({ kind: "table", name: "order_items" })
    expect(matchPlanToCode([planned], [codeItem]).get(planned.key)).toBe(codeItem.key)
    const v = merge({ plan: mkPlan([planned]), main: snap([codeItem]) })
    expect(v.items.filter((i) => i.kind === "table")).toHaveLength(1)
    expect(v.items[0]!.status).toBe("live")
  })

  it("plural and singular tables do not match without boundTo", () => {
    const map = matchPlanToCode([pn({ kind: "table", name: "order" })], [ci({ kind: "table", name: "orders" })])
    expect(map.size).toBe(0)
  })

  it("each code item is matched at most once", () => {
    const a = pn({ kind: "endpoint", name: "x", method: "GET", path: "/orders" })
    const b = pn({ kind: "endpoint", name: "x", method: "GET", path: "/orders/" , boundTo: undefined })
    const codeItem = ci({ kind: "endpoint", name: "x", method: "GET", path: "/orders" })
    const map = matchPlanToCode([a, b], [codeItem])
    expect([...map.values()].filter((k) => k === codeItem.key)).toHaveLength(1)
  })
})

describe("link statuses", () => {
  const A = keyOfNode({ kind: "endpoint", name: "x", method: "POST", path: "/orders" })
  const nodesPlan = [pn({ kind: "endpoint", name: "x", method: "POST", path: "/orders" }), pn({ kind: "table", name: "orders" })]
  const nodesCode = [ci({ kind: "endpoint", name: "x", method: "POST", path: "/orders" }), ci({ kind: "table", name: "orders" })]

  it("plan link only is draft", () => {
    const v = merge({ plan: mkPlan(nodesPlan, [pl(A, "writes", ORDERS)]) })
    const l = get(v, linkKey(A, "writes", ORDERS))
    expect(l.kind).toBe("link")
    expect(l.status).toBe("draft")
    expect(l.dangling).toBeFalsy()
  })

  it("link in both layers is live", () => {
    const v = merge({ plan: mkPlan(nodesPlan, [pl(A, "writes", ORDERS)]), main: snap([...nodesCode, cl(A, "writes", ORDERS)]) })
    expect(get(v, linkKey(A, "writes", ORDERS)).status).toBe("live")
  })

  it("code link only is live without a plan and found next to one", () => {
    const v = merge({ main: snap([...nodesCode, cl(A, "reads", ORDERS)]) })
    expect(get(v, linkKey(A, "reads", ORDERS)).status).toBe("live")
    const w = merge({ plan: mkPlan([pn({ kind: "table", name: "unrelated" })]), main: snap([...nodesCode, cl(A, "reads", ORDERS)]) })
    expect(get(w, linkKey(A, "reads", ORDERS)).status).toBe("found")
  })

  it("a claim on an end makes a plan link in_work", () => {
    const v = merge({ plan: mkPlan(nodesPlan, [pl(A, "writes", ORDERS)]), claims: claims(ORDERS) })
    expect(get(v, linkKey(A, "writes", ORDERS)).status).toBe("in_work")
  })

  it("an overlay touching an end makes a plan link in_work", () => {
    const v = merge({
      plan: mkPlan(nodesPlan, [pl(A, "writes", ORDERS)]),
      main: snap([]),
      overlays: [snap([ci({ kind: "table", name: "orders" })], NOW, "wt:c1")],
    })
    expect(get(v, linkKey(A, "writes", ORDERS)).status).toBe("in_work")
  })

  it("a link whose end has no node is dangling and keeps its status", () => {
    const ghost = "table:ghost"
    const v = merge({ plan: mkPlan([pn({ kind: "table", name: "unrelated" })]), main: snap([...nodesCode, cl(A, "reads", ghost)]) })
    const l = get(v, linkKey(A, "reads", ghost))
    expect(l.dangling).toBe(true)
    expect(l.status).toBe("found")
  })

  it("a link between two real nodes is not dangling", () => {
    const v = merge({ main: snap([...nodesCode, cl(A, "reads", ORDERS)]) })
    expect(get(v, linkKey(A, "reads", ORDERS)).dangling).toBeFalsy()
  })
})

describe("summary blocks", () => {
  it("counts add up to the number of items", () => {
    const v = merge({
      plan: mkPlan([pn({ kind: "table", name: "orders" }), pn({ kind: "table", name: "users" })]),
      main: snap([ci({ kind: "table", name: "orders" }), ci({ kind: "table", name: "extra" })]),
    })
    const sum = Object.values(v.counts).reduce((a, b) => a + b, 0)
    expect(sum).toBe(v.items.length)
    expect(v.counts).toMatchObject({ live: 1, draft: 1, found: 1, diverged: 0, in_work: 0 })
  })

  it("pendingCount and planState before and after approval", () => {
    const n1 = pn({ kind: "table", name: "orders", rev: 1 })
    const n2 = pn({ kind: "table", name: "users", rev: 2 })
    const before = merge({ plan: mkPlan([n1, n2], [], null) })
    expect(before.plan).toMatchObject({ exists: true, pendingCount: 2, approvedRev: null })
    expect(get(before, n1.key).planState).toBe("proposed")

    const after = merge({ plan: { ...mkPlan([n1, n2], [], 1), rev: 2 } })
    expect(after.plan).toMatchObject({ pendingCount: 1, approvedRev: 1, rev: 2 })
    expect(get(after, n1.key).planState).toBe("approved")
    expect(get(after, n2.key).planState).toBe("proposed")

    const done = merge({ plan: { ...mkPlan([n1, n2], [], 2), rev: 2 } })
    expect(done.plan.pendingCount).toBe(0)
  })

  it("no plan means exists false", () => {
    const v = merge({})
    expect(v.plan.exists).toBe(false)
    expect(v.plan.pendingCount).toBe(0)
    expect(v.items).toEqual([])
    expect(v.code.hasSnapshot).toBe(false)
    expect(v.code.stale).toBe(true)
  })

  it("code.stale boundary", () => {
    const at = (age: number) => merge({ main: snap([], NOW - age) }).code
    expect(at(0).stale).toBe(false)
    expect(at(STRUCTURE_LIMITS.staleMs).stale).toBe(false)
    expect(at(STRUCTURE_LIMITS.staleMs + 1).stale).toBe(true)
    expect(at(0).hasSnapshot).toBe(true)
    expect(at(5).extractedAt).toBe(NOW - 5)
  })

  it("code.exact needs a main snapshot", () => {
    expect(merge({ main: snap([]) }).code.exact).toBe(true)
    expect(merge({}).code.exact).toBe(false)
  })

  it("code.stacks, truncated and warnings come from main", () => {
    const main = { ...snap([], NOW, "main", ["something odd"]), truncated: true }
    const c = merge({ main }).code
    expect(c.stacks).toEqual(["hono"])
    expect(c.truncated).toBe(true)
    expect(c.warnings).toContain("something odd")
  })
})

describe("resources", () => {
  const ep = (path: string, method: "GET" | "POST" = "GET") => ({
    key: keyOfNode({ kind: "endpoint", name: "x", method, path }),
    kind: "endpoint" as const,
    name: "x",
    path,
  })
  const tb = (name: string) => ({ key: keyOfNode({ kind: "table", name }), kind: "table" as const, name })

  it("assignResources groups endpoints and tables of one resource", () => {
    const items = [
      ep("/api/v1/orders"),
      ep("/api/v1/orders/{id}"),
      ep("/api/v1/products"),
      tb("orders"),
      tb("order_items"),
      tb("products"),
      tb("users"),
      { key: "service:mail", kind: "service" as const, name: "mail" },
      { key: "queue:jobs", kind: "queue" as const, name: "jobs" },
    ]
    const m = assignResources(items)
    expect(m.get(items[0]!.key)).toBe("orders")
    expect(m.get(items[1]!.key)).toBe("orders")
    expect(m.get(items[2]!.key)).toBe("products")
    expect(m.get(tb("orders").key)).toBe("orders")
    expect(m.get(tb("order_items").key)).toBe("orders")
    expect(m.get(tb("products").key)).toBe("products")
    expect(m.get(tb("users").key)).toBe("users")
    expect(m.get("service:mail")).toBeNull()
    expect(m.get("queue:jobs")).toBeNull()
  })

  it("an explicit resource wins", () => {
    const items = [{ ...ep("/api/v1/orders"), resource: "sales" }, ep("/api/v1/products")]
    expect(assignResources(items).get(items[0]!.key)).toBe("sales")
  })

  it("a link takes the resource of its from item", () => {
    const e = ep("/api/v1/orders")
    const linkKeyStr = linkKey(e.key, "writes", tb("orders").key)
    const items = [e, ep("/api/v1/products"), tb("orders"), { key: linkKeyStr, kind: "link" as const, name: "l" }]
    // The link item has no from here; the merge fills it from details, so test through mergeStructure below.
    expect(assignResources(items).get(e.key)).toBe("orders")
  })

  it("merge lands endpoints, tables and links in the right resources", () => {
    const code = [
      ci({ kind: "endpoint", name: "x", method: "POST", path: "/api/v1/orders" }),
      ci({ kind: "endpoint", name: "x", method: "GET", path: "/api/v1/orders/{id}" }),
      ci({ kind: "endpoint", name: "x", method: "GET", path: "/api/v1/products" }),
      ci({ kind: "table", name: "orders" }),
      ci({ kind: "table", name: "order_items" }),
      ci({ kind: "service", name: "api.pay.example" }),
      ci({ kind: "queue", name: "jobs" }),
    ]
    const from = code[0]!.key
    const v = merge({ main: snap([...code, cl(from, "writes", "table:orderitems")]) })
    expect(get(v, "table:orderitems").resource).toBe("orders")
    expect(get(v, code[1]!.key).resource).toBe("orders")
    expect(get(v, code[2]!.key).resource).toBe("products")
    expect(get(v, "service:api-pay-example").resource).toBeNull()
    expect(get(v, "queue:jobs").resource).toBeNull()
    expect(get(v, linkKey(from, "writes", "table:orderitems")).resource).toBe("orders")
    expect(v.resources.map((r) => r.key)).toEqual(expect.arrayContaining(["orders", "products"]))
    expect(v.resources.find((r) => r.key === "orders")!.count).toBeGreaterThanOrEqual(4)
  })
})

describe("ordering and idempotence", () => {
  const code = [
    ci({ kind: "table", name: "zeta" }),
    ci({ kind: "endpoint", name: "x", method: "POST", path: "/api/orders" }),
    ci({ kind: "endpoint", name: "x", method: "GET", path: "/api/orders" }),
    ci({ kind: "queue", name: "jobs" }),
    ci({ kind: "endpoint", name: "x", method: "GET", path: "/api/accounts" }),
    ci({ kind: "table", name: "orders" }),
    ci({ kind: "service", name: "mail" }),
  ]

  it("is deterministic regardless of input order", () => {
    const a = merge({ main: snap(code) })
    const b = merge({ main: snap([...code].reverse()) })
    expect(a.items.map((i) => i.key)).toEqual(b.items.map((i) => i.key))
  })

  it("sorts by resource with null last, then kind, then path, then method", () => {
    const v = merge({ main: snap(code) })
    const keys = v.items.map((i) => i.key)
    const nullStart = v.items.findIndex((i) => i.resource === null)
    expect(nullStart).toBeGreaterThan(-1)
    expect(v.items.slice(nullStart).every((i) => i.resource === null)).toBe(true)
    // within the "orders" resource: endpoints first, GET before POST, then the table
    const orders = v.items.filter((i) => i.resource === "orders").map((i) => i.key)
    expect(orders.indexOf("endpoint:GET /api/orders")).toBeLessThan(orders.indexOf("endpoint:POST /api/orders"))
    expect(orders.indexOf("endpoint:POST /api/orders")).toBeLessThan(orders.indexOf("table:orders"))
    // services before queues among the null group
    expect(keys.indexOf("service:mail")).toBeLessThan(keys.indexOf("queue:jobs"))
  })

  it("is idempotent", () => {
    const input: MergeInput = {
      plan: mkPlan([pn({ kind: "table", name: "orders" })], []),
      main: snap(code),
      overlays: [],
      reported: reported([ci({ kind: "table", name: "late", confidence: "likely", origin: "agent" })]),
      claims: claims(ORDERS),
      now: NOW,
    }
    expect(merge(input)).toEqual(merge(input))
    expect(JSON.parse(JSON.stringify(merge(input)))).toEqual(merge(input))
  })

  it("item ids are stable and unique", () => {
    const v = merge({ main: snap(code) })
    expect(new Set(v.items.map((i) => i.id)).size).toBe(v.items.length)
  })
})

describe("dominant first-segment groups are split", () => {
  const mk = (paths: string[]) => paths.map((p, i) => ({ key: `endpoint:GET ${p}#${i}`, kind: "endpoint" as const, name: "x", path: p }))
  const groupsOf = (paths: string[]) => {
    const items = mk(paths)
    const m = assignResources(items)
    const g = new Map<string, number>()
    for (const it of items) g.set(m.get(it.key) ?? "null", (g.get(m.get(it.key) ?? "null") ?? 0) + 1)
    return Object.fromEntries([...g].sort())
  }
  const many = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}/r${i % 7}/{id}${i >= 7 ? `/s${i}` : ""}`)
  const flask = () => [
    ...many("/api/admin", 120), ...many("/api/auth", 60), ...many("/api/p2p", 70), ...many("/api/launchpad", 30), ...many("/api/trading", 20),
    "/api/health", "/api/x/{id}", "/api/ping",
    ...Array.from({ length: 60 }, (_, i) => `/page${i % 30}`), "/login", "/favicon.ico", "/static/app.js", "/robots.txt",
  ]

  it("splits a Flask-shaped project by the second segment, small leftovers stay in the parent", () => {
    const g = groupsOf(flask())
    expect(g["api/admin"]).toBe(120)
    expect(g["api/auth"]).toBe(60)
    expect(g["api/p2p"]).toBe(70)
    expect(g["api/launchpad"]).toBe(30)
    expect(g["api/trading"]).toBe(20)
    expect(g["api"]).toBe(3) // health, ping, /api/x/{id}: groups under 3 endpoints stay with «api»
    expect(g["login"]).toBe(1)
    expect(g["api/x"]).toBeUndefined()
  })

  it("applies the rule again to a still-dominant sub-group, up to 3 levels", () => {
    const paths = [...Array.from({ length: 80 }, (_, i) => `/api/admin/users/u${i % 4}${i}`), ...Array.from({ length: 80 }, (_, i) => `/api/admin/orders/o${i}`), ...Array.from({ length: 20 }, (_, i) => `/api/misc${i % 2}/z${i}`)]
    const g = groupsOf(paths)
    expect(g["admin/users"]).toBe(80)
    expect(g["admin/orders"]).toBe(80)
    // «api» is the shared deployment prefix here, so the groups start below it
  })

  it("steps over a version-like segment inside a split", () => {
    const paths = [...Array.from({ length: 70 }, (_, i) => `/api/v1/orders/o${i}`), ...Array.from({ length: 40 }, (_, i) => `/api/v1/users/u${i}`), ...Array.from({ length: 10 }, (_, i) => `/web/w${i}`)]
    const g = groupsOf(paths)
    // /api/v1 is not shared by /web/*, so the deployment prefix stays empty
    expect(g["api/v1/orders"]).toBe(70)
    expect(g["api/v1/users"]).toBe(40)
  })

  it("leaves small projects and spread-out projects alone", () => {
    expect(groupsOf(["/api/users", "/api/orders", "/api/orders/{id}", "/login"])).toEqual({ orders: 2, users: 1, login: 1 }) // «api» is the deployment prefix here, as before
    const spread = Array.from({ length: 100 }, (_, i) => `/r${i % 10}/x${i}`)
    expect(Object.keys(groupsOf(spread))).toHaveLength(10)
  })

  it("keeps the shared deployment prefix logic", () => {
    const g = groupsOf([...Array.from({ length: 60 }, (_, i) => `/api/v1/orders/o${i}`), ...Array.from({ length: 5 }, (_, i) => `/api/v1/users/u${i}`)])
    expect(g).toEqual({ orders: 60, users: 5 })
  })

  it("labels: last segment, with the parent when ambiguous", () => {
    expect([...resourceLabels(["api/admin", "api/auth", "login"]).values()]).toEqual(["admin", "auth", "login"])
    expect([...resourceLabels(["api/admin", "v2/admin"]).values()]).toEqual(["api / admin", "v2 / admin"])
  })
})
