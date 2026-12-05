import { describe, expect, it } from "vitest"
import { tableKey, type StructureItemView } from "../../../shared/structure"
import { buildErModel, groupTables, LARGE_DATA, relatedTables, shownEdges } from "./structure-er-model"
import { item, sampleTables } from "./structure-fixtures"

/** A big schema: an AI part (p2p), tables that only share a prefix (lp_, user_) and loose ones; some refer to others. */
function bigSchema(): StructureItemView[] {
  const table = (name: string, over: Partial<StructureItemView> = {}) => item(tableKey(name), { kind: "table", name, status: "live", planned: false, inCode: true, ...over })
  const ref = (to: string) => ({ columns: [{ name: "id", type: "int", primaryKey: true }, { name: `${to}_id`, type: "int", ref: `${to}.id` }] })
  return [
    ...Array.from({ length: 10 }, (_, i) => table(`p2p_t${i}`, { resource: "p2p", groupAi: true, details: i < 3 ? ref("user_accounts") : i === 3 ? ref("p2p_t0") : {} })),
    ...Array.from({ length: 8 }, (_, i) => table(`lp_t${i}`, { details: i === 0 ? ref("user_accounts") : {} })),
    table("user_accounts"),
    table("user_sessions", { details: ref("user_accounts") }),
    ...Array.from({ length: 6 }, (_, i) => table(`misc${i}`)),
    table("solo_one"),
  ]
}

describe("ER model", () => {
  it("tables carry the plain title, the name only when it differs, columns and owner status", () => {
    const m = buildErModel(sampleTables())
    const customers = m.tables.find((t) => t.key === "table:customers")!
    expect(customers).toMatchObject({ title: "Buyers", tech: "customers", status: "ok", missing: false })
    expect(customers.columns.map((c) => [c.name, c.primaryKey, c.nullable])).toEqual([["id", true, false], ["email", false, false], ["note", false, true]])
    expect(m.tables.find((t) => t.key === "table:orders")).toMatchObject({ title: "orders", tech: null })
    expect(m.tables.find((t) => t.key === "table:orderitems")!.status).toBe("planned")
  })

  it("foreign keys come from column refs, child to parent, with cardinality from nullable and unique", () => {
    const m = buildErModel(sampleTables())
    const byCol = (c: string) => m.edges.find((e) => e.column === c)!
    expect(byCol("customer_id")).toMatchObject({ from: "table:orders", to: "table:customers", fromCard: "N", toCard: "1" })
    expect(byCol("order_id")).toMatchObject({ from: "table:orderitems", to: "table:orders", fromCard: "N", toCard: "1" })
    expect(byCol("coupon_id")).toMatchObject({ toCard: "0..1" })
    const oneToOne = buildErModel([item("table:a", { kind: "table", name: "a", details: { columns: [{ name: "b_id", type: "uuid", ref: "b.id", unique: true }] } }), item("table:b", { kind: "table", name: "b" })])
    expect(oneToOne.edges[0]).toMatchObject({ fromCard: "1", toCard: "1" })
  })

  it("a reference to a table that is not in the schema becomes a placeholder", () => {
    const m = buildErModel(sampleTables())
    expect(m.tables.find((t) => t.key === "table:coupons")).toMatchObject({ missing: true, columns: [] })
    expect(m.edges.find((e) => e.column === "coupon_id")!.to).toBe("table:coupons")
  })

  it("relations add what columns did not say, without doubling a foreign key a column already drew", () => {
    const items = [
      item("table:orders", { kind: "table", name: "orders", details: { columns: [{ name: "customer_id", type: "uuid", ref: "customers.id" }], relations: [{ to: "customers", kind: "fk", via: "customer_id" }, { to: "order_items", kind: "many" }] } }),
      item("table:customers", { kind: "table", name: "customers" }),
      item("table:orderitems", { kind: "table", name: "order_items" }),
    ]
    const m = buildErModel(items)
    expect(m.edges.filter((e) => e.to === "table:customers")).toHaveLength(1)
    expect(m.edges.find((e) => e.to === "table:orderitems")).toMatchObject({ from: "table:orders", column: null, toCard: "N" })
  })

  it("the search dims tables that do not match (name, summary, column names)", () => {
    const dim = (q: string) => buildErModel(sampleTables(), q).tables.filter((t) => t.dim).map((t) => t.key)
    expect(dim("")).toEqual([])
    expect(dim("buyer")).toEqual(["table:orders", "table:orderitems", "table:coupons"])
    expect(dim("sku")).toContain("table:orders")
    expect(dim("sku")).not.toContain("table:orderitems")
  })

  it("lists the neighbours of a table", () => {
    const m = buildErModel(sampleTables())
    expect(relatedTables(m, "table:orders")).toEqual({ parents: ["table:customers", "table:coupons"], children: ["table:orderitems"] })
  })

  it("a big schema: tables go to their part, else to the tables that share their name prefix, else to the leftovers", () => {
    const items = bigSchema()
    const m = buildErModel(items)
    expect(m.tables.length).toBeGreaterThan(LARGE_DATA)
    const groups = groupTables(m, items, new Map([["p2p", "P2P-обмен"]]))
    expect(groups.map((g) => [g.id, g.label, g.tables.length])).toEqual([["part:p2p", "P2P-обмен", 10], ["prefix:lp", "lp", 8], ["prefix:user", "user", 2], ["rest", "", 7]])
    expect(groups.at(-1)).toMatchObject({ rest: true })
    // a prefix nobody shares is not a group of one
    expect(groups.at(-1)!.tables).toContain(tableKey("solo_one"))
    // every table is in exactly one frame
    expect(groups.flatMap((g) => g.tables).sort()).toEqual(m.tables.map((t) => t.key).sort())
  })

  it("lines of a big schema: references into a folded frame become one line with their count; inside an open frame they stay table to table", () => {
    const items = bigSchema()
    const m = buildErModel(items)
    const groups = groupTables(m, items)
    const groupOf = new Map(groups.flatMap((g) => g.tables.map((key) => [key, g.id] as const)))
    const folded = shownEdges(m, groupOf, new Set())
    expect(folded.map((e) => [e.from, e.to, e.count]).sort()).toEqual([["part:p2p", "prefix:user", 3], ["prefix:lp", "prefix:user", 1]])
    // inside one folded frame nothing is drawn (p2p_t3 -> p2p_t0, user_sessions -> user_accounts)
    expect(folded.some((e) => e.from === e.to)).toBe(false)
    const open = shownEdges(m, groupOf, new Set(["part:p2p", "prefix:user"]))
    expect(open.find((e) => e.from === tableKey("p2p_t3"))).toMatchObject({ to: tableKey("p2p_t0"), column: "p2p_t0_id", fromCard: "N", toCard: "1" })
    expect(open.find((e) => e.from === tableKey("p2p_t0"))).toMatchObject({ to: tableKey("user_accounts") })
    expect(open.find((e) => e.from === tableKey("p2p_t0"))!.count).toBeUndefined()
    expect(open.find((e) => e.from === "prefix:lp")).toMatchObject({ to: tableKey("user_accounts"), count: 1 })
  })
})
