import { readFileSync } from "node:fs"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { CodeItem } from "../../../../shared/structure"
import { StructureExtractorUnavailable, extractStructure } from "../extract"
import { byKey, endpoints, extractFixture, extractMem } from "./helpers"

const P = "endpoint:"
// The fixture registers cors() and compress() on the root app before mounting. Whether the extractor
// attributes those root-level use() calls to mounted routes is its choice (the contract's golden
// lists leave them out), so they are ignored here; the rest of the chain must match exactly.
const ROOT_LEVEL = new Set(["cors", "compress"])
const mw = (it: CodeItem) => (it.details?.middleware ?? []).filter((n) => !ROOT_LEVEL.has(n))
const statuses = (it: CodeItem) => (it.details?.outputs ?? []).map((o) => o.status)
const input = (it: CodeItem, place: string) => (it.details?.inputs ?? []).filter((i) => i.in === place)
const field = (it: CodeItem, place: string, name: string) =>
  input(it, place)
    .flatMap((i) => i.fields ?? [])
    .find((f) => f.name === name)

const GOLDEN = [
  "GET /health",
  "GET /api/v1/health",
  "POST /api/v1/auth/login",
  "POST /api/v1/auth/refresh",
  "POST /api/v1/auth/logout",
  "GET /api/v1/me",
  "GET /api/v1/products",
  "GET /api/v1/products/{}",
  "POST /api/v1/products",
  "PATCH /api/v1/products/{}",
  "DELETE /api/v1/products/{}",
  "GET /api/v1/orders",
  "GET /api/v1/orders/{}",
  "POST /api/v1/orders",
  "POST /api/v1/orders/{}/status",
  "POST /api/v1/orders/{}/reserve",
  "GET /api/v1/widgets/{}",
  "PUT /api/v1/settings/theme",
]

describe("fixture: endpoints", () => {
  it("finds exactly the 18 endpoints", async () => {
    const { items } = await extractFixture().result
    const keys = endpoints(items).map((i) => i.key).sort()
    expect(keys).toEqual(GOLDEN.map((g) => P + g).sort())
  })

  it("reports the hono stack and scans files without aborting", async () => {
    const r = await extractFixture().result
    expect(r.stacks).toContain("hono")
    expect(r.filesScanned).toBeGreaterThan(10)
    expect(r.truncated).toBe(false)
  })

  it("never reports routes from ignored files", async () => {
    const { items } = await extractFixture().result
    const all = JSON.stringify(items)
    expect(all).not.toContain("should-not-appear")
    expect(all).not.toContain("dist-should-not-appear")
  })

  it("warns about the broken file and still extracts the rest", async () => {
    const r = await extractFixture().result
    expect(r.warnings.some((w) => w.includes("broken.ts"))).toBe(true)
    expect(endpoints(r.items)).toHaveLength(18)
  })

  it("does not treat notFound and onError as routes", async () => {
    const { items } = await extractFixture().result
    expect(endpoints(items).every((i) => i.method !== undefined && i.path !== undefined)).toBe(true)
    expect(JSON.stringify(items)).not.toContain("not_found")
  })

  it("keeps parameter names in the display path", async () => {
    const { items } = await extractFixture().result
    expect(byKey(items, P + "GET /api/v1/orders/{}").path).toBe("/api/v1/orders/{id}")
    expect(byKey(items, P + "GET /api/v1/widgets/{}").path).toBe("/api/v1/widgets/{id}")
  })

  it("every item is exact and comes from the extractor", async () => {
    const { items } = await extractFixture().result
    for (const it of items) {
      expect(it.confidence).toBe("exact")
      expect(it.origin).toBe("extractor")
    }
  })
})

describe("fixture: middleware", () => {
  it("applies middleware in order and only to routes registered after use()", async () => {
    const { items } = await extractFixture().result
    expect(mw(byKey(items, P + "GET /health"))).toEqual([])
    expect(mw(byKey(items, P + "GET /api/v1/health"))).toEqual([])
    expect(mw(byKey(items, P + "POST /api/v1/auth/login"))).toEqual(["perIp", "perCredential"])
    expect(mw(byKey(items, P + "POST /api/v1/auth/refresh"))).toEqual(["perIp"])
    expect(mw(byKey(items, P + "POST /api/v1/auth/logout"))).toEqual([])
  })

  it("routes mounted after use() get the authenticate middleware first", async () => {
    const { items } = await extractFixture().result
    expect(mw(byKey(items, P + "GET /api/v1/me"))).toContain("authenticate")
    expect(mw(byKey(items, P + "POST /api/v1/products"))).toEqual(["authenticate", "staffOnly"])
    expect(mw(byKey(items, P + "PATCH /api/v1/products/{}"))).toEqual(["authenticate", "staffOnly"])
    expect(mw(byKey(items, P + "DELETE /api/v1/products/{}"))).toEqual(["authenticate", "adminOnly"])
    expect(mw(byKey(items, P + "POST /api/v1/orders/{}/reserve"))).toEqual(["authenticate", "staffOnly"])
    expect(mw(byKey(items, P + "GET /api/v1/products"))).toEqual(["authenticate"])
  })
})

describe("fixture: statuses and evidence", () => {
  it("collects response statuses", async () => {
    const { items } = await extractFixture().result
    expect(statuses(byKey(items, P + "POST /api/v1/auth/logout"))).toEqual([204])
    expect(statuses(byKey(items, P + "POST /api/v1/orders"))).toEqual(expect.arrayContaining([200, 201]))
    expect(statuses(byKey(items, P + "GET /api/v1/orders"))).toContain(200)
    expect(statuses(byKey(items, P + "POST /api/v1/products"))).toContain(201)
    expect(statuses(byKey(items, P + "DELETE /api/v1/products/{}"))).toContain(204)
  })

  it("gives every item real evidence under the fixture root", async () => {
    const { root, result } = extractFixture()
    const { items } = await result
    expect(items.length).toBeGreaterThan(20)
    for (const it of items) {
      const ev = it.evidence[0]!
      expect(ev.file).not.toContain("\\")
      expect(ev.file.startsWith("/")).toBe(false)
      expect(ev.file.includes("..")).toBe(false)
      const lines = readFileSync(join(root, ev.file), "utf8").split("\n")
      expect(ev.line).toBeGreaterThanOrEqual(1)
      expect(ev.line).toBeLessThanOrEqual(lines.length)
      if (it.kind === "endpoint") {
        expect(lines[ev.line - 1]).toMatch(/\.(get|post|put|patch|delete|on|all)\(|openapi|createRoute|path:/)
      }
    }
  })

  it("puts the evidence of an endpoint in the file that registers it", async () => {
    const { items } = await extractFixture().result
    expect(byKey(items, P + "POST /api/v1/orders").evidence[0]!.file).toBe("apps/api/src/routes/orders.ts")
    expect(byKey(items, P + "GET /health").evidence[0]!.file).toBe("apps/api/src/app.ts")
    expect(byKey(items, P + "PUT /api/v1/settings/theme").evidence[0]!.file).toBe("apps/api/src/routes/settings.ts")
  })
})

describe("fixture: inputs", () => {
  it("resolves the order submit body across packages", async () => {
    const { items } = await extractFixture().result
    const ep = byKey(items, P + "POST /api/v1/orders")
    const body = input(ep, "body")
    expect(body.some((i) => i.schemaRef === "OrderSubmitRequestSchema")).toBe(true)
    for (const n of ["id", "customerId", "items", "note"]) expect(field(ep, "body", n), n).toBeDefined()
    expect(field(ep, "body", "note")).toMatchObject({ optional: true, nullable: true })
    expect(field(ep, "body", "items")?.type).toBe("array")
  })

  it("resolves the query schema", async () => {
    const { items } = await extractFixture().result
    const ep = byKey(items, P + "GET /api/v1/orders")
    const status = field(ep, "query", "status")
    expect(status).toMatchObject({ type: "enum", optional: true })
    expect(status?.enum).toEqual(["new", "confirmed", "completed", "cancelled"])
    expect(field(ep, "query", "limit")).toMatchObject({ type: "number", optional: true })
  })

  it("follows the idOf helper to the params schema", async () => {
    const { items } = await extractFixture().result
    const ep = byKey(items, P + "GET /api/v1/orders/{}")
    expect(field(ep, "params", "id")).toBeDefined()
    expect(input(ep, "params").some((i) => i.schemaRef === "IdSchema")).toBe(true)
  })

  it("reads .partial() as all-optional", async () => {
    const { items } = await extractFixture().result
    const ep = byKey(items, P + "PATCH /api/v1/products/{}")
    for (const n of ["sku", "name", "price"]) expect(field(ep, "body", n), n).toMatchObject({ optional: true })
  })

  it("reads a required body schema", async () => {
    const { items } = await extractFixture().result
    const ep = byKey(items, P + "POST /api/v1/auth/login")
    expect(field(ep, "body", "login")).toBeDefined()
    expect(field(ep, "body", "password")).toBeDefined()
    expect(field(ep, "body", "login")?.optional).toBeFalsy()
  })

  it("adds path parameters from the template", async () => {
    const { items } = await extractFixture().result
    const ep = byKey(items, P + "POST /api/v1/orders/{}/status")
    expect(field(ep, "params", "id")).toBeDefined()
    expect(field(ep, "body", "status")?.type).toBe("enum")
  })

  it("reads zValidator with an extended schema", async () => {
    const { items } = await extractFixture().result
    const ep = byKey(items, P + "PUT /api/v1/settings/theme")
    expect(input(ep, "body").some((i) => i.schemaRef === "ThemeSchema")).toBe(true)
    expect(field(ep, "body", "mode")).toMatchObject({ type: "enum", enum: ["light", "dark"] })
    expect(field(ep, "body", "accent")).toMatchObject({ optional: true })
  })

  it("reads an @hono/zod-openapi createRoute", async () => {
    const { items } = await extractFixture().result
    const ep = byKey(items, P + "GET /api/v1/widgets/{}")
    expect(statuses(ep)).toEqual(expect.arrayContaining([200, 404]))
    expect(field(ep, "params", "id")).toBeDefined()
    expect(ep.method).toBe("GET")
  })
})

describe("inline sources", () => {
  it("marks .pick as inexact", async () => {
    const { items } = await extractMem({
      "a.ts": `
import { Hono } from 'hono'
import { z } from 'zod'
const Base = z.object({ a: z.string(), b: z.number() })
const Picked = Base.pick({ a: true })
export const r = new Hono()
r.post('/p', async (c) => {
  const x = await parseJson(c, Picked)
  return c.json(x)
})
`,
    })
    const ep = byKey(items, P + "POST /p")
    expect(input(ep, "body").some((i) => i.inexact === true)).toBe(true)
  })

  it("an .all route is recorded with a warning, never silently", async () => {
    const r = await extractMem({
      "a.ts": `
import { Hono } from 'hono'
const r = new Hono()
r.all('/any', (c) => c.text('x'))
export default r
`,
    })
    expect(r.items.some((i) => i.kind === "endpoint" && i.path === "/any")).toBe(true)
    expect(r.warnings.some((w) => /all/i.test(w))).toBe(true)
  })

  it("reports an unmounted router with a warning", async () => {
    const r = await extractMem({
      "a.ts": `
import { Hono } from 'hono'
export function lonely() {
  const r = new Hono()
  r.get('/solo', (c) => c.json({}))
  return r
}
`,
    })
    expect(r.items.some((i) => i.key === P + "GET /solo")).toBe(true)
    expect(r.warnings.some((w) => /unmounted/i.test(w))).toBe(true)
  })

  it("accumulates mount prefixes through nested routers and constants", async () => {
    const { items } = await extractMem({
      "a.ts": `
import { Hono } from 'hono'
import { inner } from './inner'
const BASE = '/api'
const app = new Hono()
const v2 = new Hono()
v2.route('/deep', inner())
app.route(BASE + '/v2', v2)
`,
      "inner.ts": `
import { Hono } from 'hono'
export function inner() {
  const r = new Hono()
  r.get('/leaf/:id', (c) => c.json({}))
  return r
}
`,
    })
    expect(items.some((i) => i.key === P + "GET /api/v2/deep/leaf/{}")).toBe(true)
  })

  it("handles chained registration and .on(method, path)", async () => {
    const { items } = await extractMem({
      "a.ts": `
import { Hono } from 'hono'
const app = new Hono().get('/one', (c) => c.json({})).post('/two', (c) => c.json({}, 201))
app.on('DELETE', '/three', (c) => c.body(null, 204))
export default app
`,
    })
    for (const k of ["GET /one", "POST /two", "DELETE /three"]) expect(items.some((i) => i.key === P + k), k).toBe(true)
  })

  it("applies a path-scoped use() only to matching routes", async () => {
    const { items } = await extractMem({
      "a.ts": `
import { Hono } from 'hono'
const app = new Hono()
app.use('/admin/*', guard)
app.get('/admin/x', (c) => c.json({}))
app.get('/open', (c) => c.json({}))
export default app
`,
    })
    expect(mw(byKey(items, P + "GET /admin/x"))).toEqual(["guard"])
    expect(mw(byKey(items, P + "GET /open"))).toEqual([])
  })

  it("one broken file does not abort the others", async () => {
    const r = await extractMem({
      "bad.ts": "export const x = 'unterminated\nconst = ;\n",
      "good.ts": "import { Hono } from 'hono'\nconst app = new Hono()\napp.get('/ok', (c) => c.json({}))\n",
    })
    expect(r.items.some((i) => i.key === P + "GET /ok")).toBe(true)
  })
})

describe("limits", () => {
  const many = () => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 6; i++) {
      files[`r${i}.ts`] = `import { Hono } from 'hono'\nconst app = new Hono()\napp.get('/r${i}', (c) => c.json({}))\n`
    }
    return files
  }

  it("maxFiles sets truncated and warns", async () => {
    const r = await extractMem(many(), { maxFiles: 2 })
    expect(r.truncated).toBe(true)
    expect(r.warnings.length).toBeGreaterThan(0)
    expect(r.filesScanned).toBeLessThanOrEqual(2)
  })

  it("budgetMs sets truncated and returns what was found", async () => {
    let t = 0
    const r = await extractMem(many(), { budgetMs: 10, now: () => (t += 1000) })
    expect(r.truncated).toBe(true)
    expect(r.warnings.length).toBeGreaterThan(0)
  })

  it("without limits nothing is truncated", async () => {
    const r = await extractMem(many())
    expect(r.truncated).toBe(false)
    expect(endpoints(r.items)).toHaveLength(6)
  })
})

describe("typescript unavailable", () => {
  afterEach(() => {
    vi.doUnmock("typescript")
    vi.resetModules()
  })

  it("throws StructureExtractorUnavailable when typescript cannot be loaded and none is injected", async () => {
    vi.resetModules()
    vi.doMock("typescript", () => {
      throw new Error("Cannot find module 'typescript'")
    })
    const mod = await import("../extract")
    await expect(mod.extractStructure({ root: "/mem" })).rejects.toMatchObject({ code: "EXTRACTOR_UNAVAILABLE" })
    await expect(mod.extractStructure({ root: "/mem" })).rejects.toBeInstanceOf(mod.StructureExtractorUnavailable)
  })

  it("exports the error class with the stable code", () => {
    expect(new StructureExtractorUnavailable("x").code).toBe("EXTRACTOR_UNAVAILABLE")
    expect(typeof extractStructure).toBe("function")
  })
})
