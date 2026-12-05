import { describe, expect, it } from "vitest"
import type { CodeItem } from "../../../../shared/structure"
import { byKey, extractFixture, extractMem, hasLink, linkItems, tables } from "./helpers"

const col = (t: CodeItem, name: string) => (t.details?.columns ?? []).find((c) => c.name === name)

describe("fixture: tables", () => {
  it("finds exactly the five tables", async () => {
    const { items, stacks } = await extractFixture().result
    expect(tables(items).map((t) => t.key).sort()).toEqual(
      ["table:users", "table:categories", "table:products", "table:orders", "table:orderitems"].sort(),
    )
    expect(stacks).toContain("drizzle")
  })

  it("uses the db name for order_items", async () => {
    const { items } = await extractFixture().result
    expect(byKey(items, "table:orderitems").name).toBe("order_items")
  })

  it("expands the createdAt helper factory to a timestamp", async () => {
    const { items } = await extractFixture().result
    const c = col(byKey(items, "table:users"), "created_at")
    expect(c?.type).toBe("timestamp")
    expect(c?.optional).toBeFalsy()
    expect(c?.nullable).toBeFalsy()
  })

  it("reads pgEnum values for enum columns", async () => {
    const { items } = await extractFixture().result
    const role = col(byKey(items, "table:users"), "role")
    expect(role?.type).toBe("enum")
    expect(role?.enum).toEqual(["admin", "manager", "customer"])
    const status = col(byKey(items, "table:orders"), "status")
    expect(status?.enum).toEqual(["new", "confirmed", "completed", "cancelled"])
  })

  it("marks primary keys and nullability", async () => {
    const { items } = await extractFixture().result
    const users = byKey(items, "table:users")
    expect(col(users, "id")).toMatchObject({ type: "uuid", primaryKey: true })
    expect(col(users, "login")?.nullable).toBeFalsy()
    const orders = byKey(items, "table:orders")
    expect(col(orders, "note")?.nullable).toBe(true)
    expect(col(orders, "number")?.type).toBe("number")
  })

  it("reads column references with db names", async () => {
    const { items } = await extractFixture().result
    expect(col(byKey(items, "table:categories"), "parent_id")?.ref).toBe("categories.id")
    expect(col(byKey(items, "table:orderitems"), "order_id")?.ref).toBe("orders.id")
    expect(col(byKey(items, "table:products"), "category_id")?.ref).toBe("categories.id")
    expect(col(byKey(items, "table:orders"), "customer_id")?.ref).toBe("users.id")
  })

  it("reads indexes from the third argument", async () => {
    const { items } = await extractFixture().result
    const products = byKey(items, "table:products")
    expect(products.details?.indexes).toHaveLength(2)
    expect(products.details?.indexes?.some((i) => i.unique && i.name === "products_sku_uq")).toBe(true)
    expect(products.details?.indexes?.some((i) => !i.unique && i.name === "products_category_idx")).toBe(true)
    const oi = byKey(items, "table:orderitems")
    const uq = oi.details?.indexes?.find((i) => i.unique)
    expect(uq?.columns).toHaveLength(2)
    expect(uq?.name).toBe("order_items_order_product_uq")
  })

  it("reads relations() into details.relations", async () => {
    const { items } = await extractFixture().result
    const rel = byKey(items, "table:orders").details?.relations ?? []
    expect(rel).toEqual(expect.arrayContaining([expect.objectContaining({ to: "users", kind: "one" }), expect.objectContaining({ to: "order_items", kind: "many" })]))
  })

  it("turns .references into fk relations", async () => {
    const { items } = await extractFixture().result
    const rel = byKey(items, "table:orderitems").details?.relations ?? []
    expect(rel.filter((r) => r.kind === "fk").map((r) => r.to).sort()).toEqual(["orders", "products"])
  })

  it("evidence points at the table declaration", async () => {
    const { items } = await extractFixture().result
    const t = byKey(items, "table:users")
    expect(t.evidence[0]!.file).toBe("apps/api/src/db/schema.ts")
    expect(t.evidence[0]!.line).toBeGreaterThan(1)
  })
})

describe("fixture: reference links", () => {
  it("emits a references link per foreign key, self reference included", async () => {
    const { items } = await extractFixture().result
    expect(hasLink(items, "table:orderitems", "references", "table:orders")).toBe(true)
    expect(hasLink(items, "table:orderitems", "references", "table:products")).toBe(true)
    expect(hasLink(items, "table:orders", "references", "table:users")).toBe(true)
    expect(hasLink(items, "table:products", "references", "table:categories")).toBe(true)
    expect(hasLink(items, "table:categories", "references", "table:categories")).toBe(true)
    const refs = linkItems(items).filter((l) => l.details?.relation === "references")
    expect(refs).toHaveLength(5)
  })

  it("these links are exact with evidence on the column line", async () => {
    const { items } = await extractFixture().result
    const l = linkItems(items).find((x) => x.details?.from === "table:categories" && x.details?.to === "table:categories")!
    expect(l.confidence).toBe("exact")
    expect(l.evidence[0]!.file).toBe("apps/api/src/db/schema.ts")
  })
})

describe("inline drizzle sources", () => {
  it("reads sqliteTable and a pgSchema table", async () => {
    const { items } = await extractMem({
      "s.ts": `
import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core'
import { pgSchema, uuid } from 'drizzle-orm/pg-core'
export const notes = sqliteTable('notes', { id: integer('id').primaryKey(), body: text('body') })
const app = pgSchema('app')
export const tags = app.table('tags', { id: uuid('id').primaryKey() })
`,
    })
    expect(items.some((i) => i.key === "table:notes")).toBe(true)
    expect(items.some((i) => i.key === "table:tags")).toBe(true)
  })

  it("keeps the raw db type of an unknown column constructor", async () => {
    const { items } = await extractMem({
      "s.ts": `
import { pgTable, inet, uuid } from 'drizzle-orm/pg-core'
export const hosts = pgTable('hosts', { id: uuid('id').primaryKey(), addr: inet('addr') })
`,
    })
    expect(col(byKey(items, "table:hosts"), "addr")?.type).toBe("inet")
  })

  it("an unresolvable helper gives type unknown, not a crash", async () => {
    const { items } = await extractMem({
      "s.ts": `
import { pgTable, uuid } from 'drizzle-orm/pg-core'
import { mystery } from 'somewhere-external'
export const odd = pgTable('odd', { id: uuid('id').primaryKey(), weird: mystery() })
`,
    })
    const odd = byKey(items, "table:odd")
    expect(odd.details?.columns?.some((c) => c.type === "unknown")).toBe(true)
  })

  it("ignores non-exported nested declarations", async () => {
    const { items } = await extractMem({
      "s.ts": `
import { pgTable, uuid } from 'drizzle-orm/pg-core'
export const real = pgTable('real', { id: uuid('id').primaryKey() })
function factory() {
  const hidden = pgTable('hidden', { id: uuid('id') })
  return hidden
}
`,
    })
    expect(items.some((i) => i.key === "table:real")).toBe(true)
    expect(items.some((i) => i.key === "table:hidden")).toBe(false)
  })
})
