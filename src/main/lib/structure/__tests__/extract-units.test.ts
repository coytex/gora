import { describe, expect, it } from "vitest"
import { baseKey, endpointSuffixMatch, keyOfNode, parseKey, resolveRef, scopeKey, unitOfKey, type CodeItem } from "../../../../shared/structure"
import { extractProject } from "../extract/project"
import { extractStructure } from "../extract"
import { copyFixture, copyMonorepo } from "./helpers"

const t = (key: string, p?: Record<string, string | number>) => `${key}${p ? ` ${JSON.stringify(p)}` : ""}`
let cached: ReturnType<typeof extractProject> | null = null
const mono = () => (cached ??= extractProject({ root: copyMonorepo(), t }))
const keys = (items: CodeItem[], kind: CodeItem["kind"]) => items.filter((i) => i.kind === kind).map((i) => i.key).sort()

describe("scoped keys (helpers)", () => {
  it("parses, scopes and unscopes endpoint and table keys; other keys are untouched", () => {
    expect(parseKey("endpoint:api/GET /health")).toEqual({ kind: "endpoint", unit: "api", rest: "GET /health" })
    expect(parseKey("endpoint:GET /health")).toEqual({ kind: "endpoint", unit: null, rest: "GET /health" })
    expect(parseKey("table:billing/users")).toEqual({ kind: "table", unit: "billing", rest: "users" })
    expect(parseKey("unit:billing")).toEqual({ kind: "unit", unit: "billing", rest: "" })
    expect(scopeKey("endpoint:GET /x", "api")).toBe("endpoint:api/GET /x")
    expect(scopeKey("endpoint:api/GET /x", "other")).toBe("endpoint:api/GET /x")
    expect(scopeKey("queue:jobs", "api")).toBe("queue:jobs")
    expect(scopeKey("table:users", null)).toBe("table:users")
    expect(baseKey("endpoint:api/GET /x")).toBe("endpoint:GET /x")
    expect(unitOfKey("table:a/b")).toBe("a")
    expect(unitOfKey("queue:a")).toBeNull()
    expect(keyOfNode({ kind: "endpoint", name: "x", method: "GET", path: "/Health", unit: "Billing" })).toBe("endpoint:billing/GET /health")
    expect(keyOfNode({ kind: "table", name: "Users", unit: "api" })).toBe("table:api/users")
    expect(keyOfNode({ kind: "table", name: "Users" })).toBe("table:users")
  })

  it("suffix matching works inside a unit and never across two different units", () => {
    expect(endpointSuffixMatch("endpoint:GET /orders/{}", "endpoint:api/GET /v1/orders/{}")).toBe(true)
    expect(endpointSuffixMatch("endpoint:api/GET /orders/{}", "endpoint:api/GET /v1/orders/{}")).toBe(true)
    expect(endpointSuffixMatch("endpoint:billing/GET /orders/{}", "endpoint:api/GET /v1/orders/{}")).toBe(false)
    expect(endpointSuffixMatch("endpoint:GET /orders/{}", "endpoint:GET /v1/orders/{}")).toBe(true)
  })

  it("resolveRef: ambiguity across units, <unit>/ref, unit: keys", () => {
    const nodes = [
      { key: "endpoint:api/GET /health", kind: "endpoint" as const, name: "GET /health", method: "GET", path: "/health" },
      { key: "endpoint:billing/GET /health", kind: "endpoint" as const, name: "GET /health", method: "GET", path: "/health" },
      { key: "table:api/users", kind: "table" as const, name: "users" },
      { key: "table:billing/users", kind: "table" as const, name: "users" },
      { key: "endpoint:api/POST /orders", kind: "endpoint" as const, name: "POST /orders", method: "POST", path: "/orders" },
    ]
    expect(resolveRef("GET /health", nodes)).toBeNull()
    expect(resolveRef("users", nodes)).toBeNull()
    expect(resolveRef("billing/GET /health", nodes)).toBe("endpoint:billing/GET /health")
    expect(resolveRef("billing/users", nodes)).toBe("table:billing/users")
    expect(resolveRef("POST /orders", nodes)).toBe("endpoint:api/POST /orders")
    expect(resolveRef("unit:api", nodes, ["api"])).toBe("unit:api")
    expect(resolveRef("unit:ghost", nodes, ["api"])).toBeNull()
    expect(resolveRef("endpoint:api/GET /health", nodes)).toBe("endpoint:api/GET /health")
  })
})

describe("per-unit extraction of the fixture monorepo", () => {
  it("lists the units and tags every endpoint and table with its unit", async () => {
    const r = await mono()
    expect(r.units?.map((u) => u.key)).toEqual(["api", "billing", "ledger", "reports", "worker"])
    for (const i of r.items.filter((x) => x.kind === "endpoint" || x.kind === "table")) {
      expect(i.unit, i.key).toBeTruthy()
      expect(parseKey(i.key).unit).toBe(i.unit)
    }
  })

  it("two /health endpoints and two users tables both survive, under scoped keys", async () => {
    const r = await mono()
    expect(keys(r.items, "endpoint")).toEqual([
      "endpoint:api/GET /health", "endpoint:api/GET /orders/{}", "endpoint:api/POST /orders", "endpoint:billing/GET /health", "endpoint:billing/POST /charges",
      "endpoint:reports/GET /health", "endpoint:reports/GET /reports/{}",
    ])
    expect(keys(r.items, "table")).toEqual(["table:api/users", "table:billing/users"])
  })

  it("evidence paths stay relative to the project root", async () => {
    const r = await mono()
    const e = r.items.find((i) => i.key === "endpoint:billing/POST /charges")!
    expect(e.evidence[0]!.file).toBe("services/billing/src/app.ts")
    const tbl = r.items.find((i) => i.key === "table:api/users")!
    expect(tbl.evidence[0]!.file).toBe("services/api/src/schema.ts")
    for (const i of r.items) for (const ev of i.evidence) expect(ev.file.startsWith("/")).toBe(false)
  })

  it("warns, through the language pack, about the unit whose stack is not read, naming it and its stacks", async () => {
    const r = await mono()
    expect(r.warnings).toContain('structure.units.unrecognisedWarning {"unit":"ledger","stacks":"gin"}')
    expect(r.warnings.filter((w) => w.startsWith("structure.units.unrecognisedWarning"))).toHaveLength(1)
    expect(r.units?.find((u) => u.key === "ledger")?.recognised).toBe(false)
    // the Python unit is read, inside its own folder only
    expect(r.units?.find((u) => u.key === "reports")?.recognised).toBe(true)
    for (const i of r.items.filter((x) => x.unit === "reports")) for (const ev of i.evidence) expect(ev.file.startsWith("services/reports/")).toBe(true)
    for (const i of r.items.filter((x) => x.unit && x.unit !== "reports" && x.kind !== "link")) for (const ev of i.evidence) expect(ev.file.endsWith(".py")).toBe(false)
    // the worker's consumer was read, so it counts as recognised
    expect(r.units?.find((u) => u.key === "worker")?.recognised).toBe(true)
  })
})

describe("links between the units", () => {
  const link = (items: CodeItem[], from: string, rel: string, to: string) => items.find((i) => i.kind === "link" && i.details?.from === from && i.details.relation === rel && i.details.to === to)

  it("an HTTP call through BILLING_URL links the calling endpoint to the matching endpoint of the other unit", async () => {
    const r = await mono()
    const l = link(r.items, "endpoint:api/POST /orders", "calls", "endpoint:billing/POST /charges")
    expect(l).toBeTruthy()
    expect(l!.confidence).toBe("exact") // the compose env value points at the unit
    expect(l!.evidence[0]!.file).toBe("services/api/src/app.ts")
  })

  it("makes no outside service node for the internal call", async () => {
    const r = await mono()
    expect(r.items.filter((i) => i.kind === "service")).toEqual([])
    expect(r.items.some((i) => i.kind === "link" && String(i.details?.to).startsWith("service:"))).toBe(false)
    expect(r.logic.edges.some((e) => e.to.startsWith("service:"))).toBe(false)
    expect(r.logic.edges.some((e) => e.from === "endpoint:api/POST /orders" && e.to === "endpoint:billing/POST /charges")).toBe(true)
  })

  it("a queue published in one unit and consumed in another: one queue node, a publish link and a consume link", async () => {
    const r = await mono()
    expect(keys(r.items, "queue")).toEqual(["queue:order-created"])
    expect(link(r.items, "endpoint:api/POST /orders", "publishes", "queue:order-created")).toBeTruthy()
    expect(link(r.items, "unit:worker", "consumes", "queue:order-created")).toBeTruthy()
    expect(r.items.find((i) => i.key === "queue:order-created")!.unit).toBeUndefined()
  })

  it("units that share the compose database are linked as likely", async () => {
    const r = await mono()
    const l = link(r.items, "unit:api", "references", "unit:billing")
    expect(l).toBeTruthy()
    expect(l!.confidence).toBe("likely")
  })

  it("scopes the table links and the flows by unit", async () => {
    const r = await mono()
    expect(link(r.items, "endpoint:api/POST /orders", "reads", "table:api/users")).toBeTruthy()
    expect(r.logic.flows.map((f) => f.key)).toEqual(expect.arrayContaining(["endpoint:api/GET /health", "endpoint:billing/GET /health"]))
  })

  it("client apps are read in a separate pass and matched across units; an ambiguous /health stays unmatched", async () => {
    const r = await mono()
    expect(r.logic.apps.map((a) => a.key)).toEqual(["app:web"])
    const byPath = Object.fromEntries(r.logic.clientCalls.map((c) => [`${c.method} ${c.pathShape}`, c.endpoint]))
    expect(byPath["POST /orders"]).toBe("endpoint:api/POST /orders")
    expect(byPath["GET /orders/{}"]).toBe("endpoint:api/GET /orders/{}")
    expect(byPath["GET /health"]).toBeNull()
    expect((await mono()).units?.some((u) => u.dir === "apps/web")).toBe(false)
  })
})

describe("one unit: nothing changes", () => {
  it("a single-backend project extracts exactly as before: plain keys, no unit on items, no units", async () => {
    const root = copyFixture()
    const plain = await extractStructure({ root })
    const project = await extractProject({ root, t })
    expect(project.units).toBeUndefined()
    expect(project.items).toEqual(plain.items)
    expect(project.items.every((i) => i.unit === undefined)).toBe(true)
    expect(project.items.some((i) => /^(endpoint|table):[a-z0-9-]+\//.test(i.key))).toBe(false)
    expect(project.logic.flows).toEqual(plain.logic.flows)
    expect(project.warnings).toEqual(plain.warnings)
  })

  it("an injected fs skips the detection (the old behaviour)", async () => {
    const r = await extractProject({ root: "/x", fs: { listFiles: async () => [], readFile: async () => "" }, t })
    expect(r.units).toBeUndefined()
    expect(r.warnings).toEqual([])
  })
})

describe("silent empty: files scanned but no stack recognised", () => {
  it("names the frameworks the manifests list", async () => {
    const detection = { units: [], libraries: [], composeServices: [], composeFile: null, seen: ["flask", "sqlalchemy"] }
    const r = await extractProject({ root: "/x", fs: { listFiles: async () => [], readFile: async () => "" }, detection, t })
    expect(r.warnings).toContain('structure.units.noStack {"frameworks":"flask, sqlalchemy"}')
    expect(r.seenStacks).toEqual(["flask", "sqlalchemy"])
  })

  it("says it without names when no manifest names a framework but files were read", async () => {
    const detection = { units: [], libraries: [], composeServices: [], composeFile: null, seen: [] }
    const fs = { listFiles: async () => ["/x/a.ts"], readFile: async () => "export const a = 1" }
    const r = await extractProject({ root: "/x", fs, detection, t })
    expect(r.filesScanned).toBeGreaterThan(0)
    expect(r.warnings).toContain("structure.units.noStackUnknown")
  })

  it("stays quiet for a recognised stack", async () => {
    const r = await extractProject({ root: copyFixture(), t })
    expect(r.warnings.some((w) => w.startsWith("structure.units."))).toBe(false)
  })
})
