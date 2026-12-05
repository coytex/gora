import { describe, expect, it } from "vitest"
import { byKey, endpoints, extractFixture, extractMem, hasLink, linkItems, linksFrom } from "./helpers"

const E = (m: string, p: string) => `endpoint:${m} ${p}`
const PAY = "service:api-payments-example"

describe("fixture: links", () => {
  it("POST /orders writes orders and order_items, reads products and calls the payment service", async () => {
    const { items } = await extractFixture().result
    const from = E("POST", "/api/v1/orders")
    expect(hasLink(items, from, "writes", "table:orders")).toBe(true)
    expect(hasLink(items, from, "writes", "table:orderitems")).toBe(true)
    expect(hasLink(items, from, "reads", "table:products")).toBe(true)
    expect(hasLink(items, from, "calls", PAY)).toBe(true)
  })

  it("simple read and write links", async () => {
    const { items } = await extractFixture().result
    expect(hasLink(items, E("GET", "/api/v1/orders"), "reads", "table:orders")).toBe(true)
    expect(hasLink(items, E("GET", "/api/v1/products"), "reads", "table:products")).toBe(true)
    expect(hasLink(items, E("POST", "/api/v1/products"), "writes", "table:products")).toBe(true)
    expect(hasLink(items, E("DELETE", "/api/v1/products/{}"), "writes", "table:products")).toBe(true)
    expect(hasLink(items, E("POST", "/api/v1/auth/login"), "reads", "table:users")).toBe(true)
  })

  it("db.query.<table>.findFirst counts as a read", async () => {
    const { items } = await extractFixture().result
    expect(hasLink(items, E("GET", "/api/v1/products/{}"), "reads", "table:products")).toBe(true)
  })

  it("the widget endpoint has no links", async () => {
    const { items } = await extractFixture().result
    expect(linksFrom(items, E("GET", "/api/v1/widgets/{}"))).toEqual([])
  })

  it("the cyclic health endpoint produces no link and terminates", async () => {
    const { items } = await extractFixture().result
    expect(linksFrom(items, E("GET", "/api/v1/health"))).toEqual([])
  })

  it("has the single payment service with its host", async () => {
    const { items } = await extractFixture().result
    const services = items.filter((i) => i.kind === "service")
    expect(services).toHaveLength(1)
    const s = byKey(items, PAY)
    expect(s.details).toMatchObject({ host: "api.payments.example", serviceKind: "http" })
    expect(s.name).toBe("api.payments.example")
  })

  it("every link is exact, has evidence in a real file, and appears once per triple", async () => {
    const { items } = await extractFixture().result
    const seen = new Set<string>()
    for (const l of linkItems(items)) {
      expect(l.confidence).toBe("exact")
      expect(l.origin).toBe("extractor")
      expect(l.evidence.length).toBeGreaterThan(0)
      expect(seen.has(l.key)).toBe(false)
      seen.add(l.key)
    }
  })

  it("evidence of a service-file link points at the operation, not the route", async () => {
    const { items } = await extractFixture().result
    const l = linkItems(items).find((x) => x.details?.from === E("POST", "/api/v1/orders") && x.details?.to === PAY)!
    expect(l.evidence[0]!.file).toBe("apps/api/src/services/payments.ts")
  })

  it("link endpoints all exist as items (no dangling links in the fixture)", async () => {
    const { items } = await extractFixture().result
    const keys = new Set(items.filter((i) => i.kind !== "link").map((i) => i.key))
    for (const l of linkItems(items)) {
      expect(keys.has(l.details!.from!), `${l.key} from`).toBe(true)
      expect(keys.has(l.details!.to!), `${l.key} to`).toBe(true)
    }
  })
})

const SCHEMA = `
import { pgTable, uuid } from 'drizzle-orm/pg-core'
export const items = pgTable('items', { id: uuid('id').primaryKey() })
export const widgetRows = pgTable('widget_rows', { id: uuid('id').primaryKey() })
`

describe("inline: depth limit and cycles", () => {
  const files = {
    "schema.ts": SCHEMA,
    "chain.ts": `
import { items } from './schema'
export function f1() { f2() }
export function f2() { f3() }
export function f3() { f4() }
export function f4() { f5() }
export function f5() { db.insert(items).values({}) }
export function g1() { g2() }
export function g2() { return db.select().from(items) }
`,
    "routes.ts": `
import { Hono } from 'hono'
import { f1, g1 } from './chain'
export const r = new Hono()
r.get('/deep', (c) => { f1(); return c.json({}) })
r.get('/shallow', (c) => { g1(); return c.json({}) })
`,
  }

  it("does not report a link found at depth 5, reports one at depth 2", async () => {
    const { items } = await extractMem(files)
    expect(hasLink(items, E("GET", "/shallow"), "reads", "table:items")).toBe(true)
    expect(hasLink(items, E("GET", "/deep"), "writes", "table:items")).toBe(false)
  })

  it("mutual recursion terminates quickly", async () => {
    const t0 = Date.now()
    const { items } = await extractMem({
      "schema.ts": SCHEMA,
      "cyc.ts": `
import { items } from './schema'
export function ping() { pong(); db.select().from(items) }
export function pong() { ping() }
`,
      "routes.ts": `
import { Hono } from 'hono'
import { ping } from './cyc'
export const r = new Hono()
r.get('/loop', (c) => { ping(); return c.json({}) })
`,
    })
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(hasLink(items, E("GET", "/loop"), "reads", "table:items")).toBe(true)
  })

  it("self recursion terminates", async () => {
    const { items } = await extractMem({
      "schema.ts": SCHEMA,
      "routes.ts": `
import { Hono } from 'hono'
import { items } from './schema'
function walk(n: number): void { if (n > 0) walk(n - 1); db.delete(items) }
export const r = new Hono()
r.delete('/walk', (c) => { walk(3); return c.body(null, 204) })
`,
    })
    expect(hasLink(items, E("DELETE", "/walk"), "writes", "table:items")).toBe(true)
  })
})

describe("inline: operation shapes", () => {
  const route = (body: string, extra = "") => ({
    "schema.ts": SCHEMA,
    "routes.ts": `
import { Hono } from 'hono'
import { items, widgetRows } from './schema'
${extra}
export const r = new Hono()
r.get('/x', async (c) => {
${body}
  return c.json({})
})
`,
  })

  it("detects tx receivers and this.db", async () => {
    const { items } = await extractMem(
      route(`
  await db.transaction(async (tx) => {
    await tx.update(items).set({})
    await this.db.insert(widgetRows).values({})
  })`),
    )
    expect(hasLink(items, E("GET", "/x"), "writes", "table:items")).toBe(true)
    expect(hasLink(items, E("GET", "/x"), "writes", "table:widgetrows")).toBe(true)
  })

  it("detects db.query.<table>.findMany", async () => {
    const { items } = await extractMem(route(`  await db.query.widgetRows.findMany()`))
    expect(hasLink(items, E("GET", "/x"), "reads", "table:widgetrows")).toBe(true)
  })

  it("detects joins as reads", async () => {
    const { items } = await extractMem(route(`  await db.select().from(items).leftJoin(widgetRows, eq(1, 1))`))
    expect(hasLink(items, E("GET", "/x"), "reads", "table:items")).toBe(true)
    expect(hasLink(items, E("GET", "/x"), "reads", "table:widgetrows")).toBe(true)
  })

  it("ignores operations on identifiers that are not known tables", async () => {
    const { items } = await extractMem(route(`  await db.insert(somethingElse).values({})`))
    expect(linksFrom(items, E("GET", "/x"))).toEqual([])
  })

  it("ignores a non-literal fetch", async () => {
    const { items } = await extractMem(route(`  const url = String(Math.random()); await fetch(url)`))
    expect(linksFrom(items, E("GET", "/x"))).toEqual([])
    expect(items.filter((i) => i.kind === "service")).toEqual([])
  })

  it("resolves a fetch whose URL is built from a constant", async () => {
    const { items } = await extractMem(
      route("  await fetch(`${BASE}/v1/ping`)", "const BASE = 'https://api.example.org'"),
    )
    expect(hasLink(items, E("GET", "/x"), "calls", "service:api-example-org")).toBe(true)
  })

  it("follows object-literal member calls (stage 2) but not class instances", async () => {
    const files = (repoDecl: string) => ({
      "schema.ts": SCHEMA,
      "routes.ts": `
import { Hono } from 'hono'
import { items } from './schema'
${repoDecl}
export const r = new Hono()
r.post('/x', (c) => { repo.save(); return c.json({}) })
`,
    })
    const literal = await extractMem(files("const repo = { save() { db.insert(items).values({}) } }"))
    expect(hasLink(literal.items, E("POST", "/x"), "writes", "table:items")).toBe(true)
    const instance = await extractMem(files("class Repo { save() { db.insert(items).values({}) } }\nconst repo = new Repo()"))
    expect(hasLink(instance.items, E("POST", "/x"), "writes", "table:items")).toBe(false)
  })

  it("emits one link per endpoint, relation and target", async () => {
    const { items } = await extractMem(
      route(`
  await db.select().from(items)
  await db.select().from(items)
  await db.query.items.findFirst()`),
    )
    expect(linkItems(items).filter((l) => l.details?.from === E("GET", "/x") && l.details?.to === "table:items" && l.details?.relation === "reads")).toHaveLength(1)
  })

  it("endpoints exist even when they have no links", async () => {
    const { items } = await extractMem(route(``))
    expect(endpoints(items)).toHaveLength(1)
  })
})
