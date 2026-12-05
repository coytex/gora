import { describe, expect, it } from "vitest"
import { allSteps, dbSteps, flowOf } from "./helpers"

describe("flow: Drizzle operations", () => {
  it("select().from(T).where(eq(..)) is a read with its where columns", async () => {
    const { flow } = await flowOf("const rows = await db.select().from(items).where(eq(items.id, 'a'))\nreturn c.json(rows)")
    const [s] = dbSteps(flow?.steps)
    expect(s).toMatchObject({ op: "select", tables: ["table:items"], where: ["id"], label: "SELECT items", confidence: "exact" })
  })

  it("joins go into `joins`", async () => {
    const { flow } = await flowOf("await db.select().from(items).leftJoin(owners, eq(items.ownerId, owners.id)).where(eq(items.qty, 1))\nreturn c.json({})")
    expect(dbSteps(flow?.steps)[0]).toMatchObject({ op: "select", tables: ["table:items"], joins: ["table:owners"], where: ["qty"] })
  })

  it("insert().values().onConflict* is an upsert with its columns", async () => {
    const { flow } = await flowOf("await db.insert(items).values({ id: 'a', name: 'n' }).onConflictDoNothing()\nreturn c.json({})")
    expect(dbSteps(flow?.steps)[0]).toMatchObject({ op: "upsert", tables: ["table:items"], columns: ["id", "name"], label: "INSERT items ON CONFLICT" })
    const plain = await flowOf("await db.insert(items).values({ id: 'a' })\nreturn c.json({})")
    expect(dbSteps(plain.flow?.steps)[0]).toMatchObject({ op: "insert", columns: ["id"] })
  })

  it("update().set().where() lists the set columns and the where columns", async () => {
    const { flow } = await flowOf("await db.update(items).set({ qty: 1, name: 'x' }).where(eq(items.id, 'a'))\nreturn c.json({})")
    expect(dbSteps(flow?.steps)[0]).toMatchObject({ op: "update", columns: ["qty", "name"], where: ["id"] })
  })

  it("delete() collects columns from comparators nested in and/or/not (at most 6)", async () => {
    const { flow } = await flowOf(
      "await db.delete(items).where(and(eq(items.id, 'a'), or(gt(items.qty, 1), not(isNull(items.name))), ne(items.ownerId, 'o'), lt(items.qty, 9)))\nreturn c.json({})",
    )
    const s = dbSteps(flow?.steps)[0]!
    expect(s.op).toBe("delete")
    expect(s.where).toEqual(["id", "qty", "name", "ownerId"])
  })

  it("db.query.<t>.findMany reads the table and its `with` relations as joins", async () => {
    const { flow } = await flowOf("await db.query.items.findMany({ where: (t, { eq }) => eq(t.ownerId, 'o'), with: { owners: true } })\nreturn c.json({})")
    expect(dbSteps(flow?.steps)[0]).toMatchObject({ op: "query", tables: ["table:items"], where: ["ownerId"], joins: ["table:owners"] })
  })

  it("$count(T) is a read", async () => {
    const { flow } = await flowOf("const n = await db.$count(items, eq(items.qty, 0))\nreturn c.json({ n })")
    expect(dbSteps(flow?.steps)[0]).toMatchObject({ op: "select", tables: ["table:items"], where: ["qty"] })
  })

  it("a transaction is a tx step whose children come from the callback, in order", async () => {
    const { flow } = await flowOf(
      "await db.transaction(async (trx) => {\n await trx.insert(owners).values({ id: 'o' })\n await trx.update(items).set({ qty: 1 })\n})\nreturn c.json({})",
    )
    const tx = flow!.steps.find((s) => s.kind === "tx")
    expect(tx?.kind === "tx" && tx.steps.map((s) => (s.kind === "db" ? `${s.op}:${s.tables[0]}` : s.kind))).toEqual(["insert:table:owners", "update:table:items"])
  })

  it("db.batch([...]) is a tx of its statements", async () => {
    const { flow } = await flowOf("await db.batch([db.insert(items).values({ id: 'a' }), db.delete(owners)])\nreturn c.json({})")
    const tx = flow!.steps.find((s) => s.kind === "tx")
    expect(tx?.kind === "tx" && tx.steps.length).toBe(2)
  })

  it("handles are never special-cased: tx, this.db and ctx.var.db all resolve", async () => {
    const { flow } = await flowOf("await c.var.db.select().from(items)\nawait c.get('x').select().from(owners)\nreturn c.json({})")
    expect(dbSteps(flow?.steps).map((s) => s.tables[0])).toEqual(["table:items", "table:owners"])
    const thisDb = await flowOf("return c.json(await svc.list())", {
      "svc.ts": "import { items } from './schema'\nexport const svc = { db: null as any, async list() { return this.db.select().from(items) } }",
    }, "import { svc } from './svc'")
    expect(dbSteps(thisDb.flow?.steps).map((s) => s.tables[0])).toEqual(["table:items"])
  })

  it("raw sql: schema-qualified names, interpolated tables and the leading verb", async () => {
    const { flow } = await flowOf("await db.execute(sql`select * from public.items join ${owners} on true`)\nawait db.execute(sql`delete from items where qty = 0`)\nreturn c.json({})")
    const [a, b] = dbSteps(flow?.steps)
    expect(a).toMatchObject({ op: "select", raw: true, tables: ["table:items", "table:owners"] })
    expect(b).toMatchObject({ op: "delete", raw: true, tables: ["table:items"] })
  })

  it("raw sql with no recognised table emits nothing and warns once with file:line", async () => {
    const { flow, logic } = await flowOf("await db.execute(sql`select 1`)\nreturn c.json({})")
    expect(dbSteps(flow?.steps)).toEqual([])
    expect(logic.warnings.filter((w) => /routes\.ts:\d+: raw SQL without a recognised table/.test(w))).toHaveLength(1)
  })

  it("a dynamic table gives no step and a warning, never a guess", async () => {
    const { flow, logic } = await flowOf("const t: any = (globalThis as any).table\nawait db.insert(t).values({ id: 'a' })\nreturn c.json({})")
    expect(dbSteps(flow?.steps)).toEqual([])
    expect(logic.warnings.some((w) => /dynamic table in insert/.test(w))).toBe(true)
  })

  it("is not fooled by Map.delete or list.update", async () => {
    const { flow } = await flowOf("const m = new Map<string, number>()\nm.delete('a')\nconst list = { update(x: unknown) { return x } }\nlist.update(items)\nreturn c.json({})")
    expect(allSteps(flow?.steps).filter((s) => s.kind === "db")).toEqual([])
  })

  it("a where that is an unresolvable variable makes the step inexact", async () => {
    const { flow } = await flowOf("const cond: any = (globalThis as any).cond\nawait db.select().from(items).where(cond)\nreturn c.json({})")
    expect(dbSteps(flow?.steps)[0]?.confidence).toBe("inexact")
    expect(flow?.inexact).toBe(true)
  })

  it("steps inside .map callbacks are marked inLoop", async () => {
    const { flow } = await flowOf("for (const id of ['a', 'b']) { await db.delete(items).where(eq(items.id, id)) }\n['a'].forEach(async (id) => { await db.delete(owners).where(eq(owners.id, id)) })\nreturn c.json({})")
    expect(dbSteps(flow?.steps).map((s) => s.inLoop)).toEqual([true, true])
  })
})
