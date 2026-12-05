import { describe, expect, it } from "vitest"
import { LOGIC_LIMITS, type FlowStep } from "../../../../shared/structure"
import { allSteps, dbSteps, extractMem, flowOf, FLOW_KEY, FLOW_SCHEMA } from "./helpers"

const calls = (steps: readonly FlowStep[] | undefined) => allSteps(steps).filter((s): s is Extract<FlowStep, { kind: "call" }> => s.kind === "call")

describe("flow: call graph", () => {
  it("follows a plain identifier into another file", async () => {
    const { flow } = await flowOf("await save(db)\nreturn c.json({})", {
      "svc.ts": "import { items } from './schema'\nexport async function save(db: any) { await db.insert(items).values({ id: 'a' }) }",
    }, "import { save } from './svc'")
    const call = calls(flow?.steps)[0]!
    expect(call).toMatchObject({ fn: "save", file: "svc.ts", line: 2 })
    expect(dbSteps(call.steps)[0]).toMatchObject({ op: "insert" })
  })

  it("follows ns.fn() of a namespace import and obj.method() of an object literal", async () => {
    const { flow } = await flowOf("await svc.save(db)\nawait repo.load(db)\nreturn c.json({})", {
      "svc.ts": "import { items } from './schema'\nexport async function save(db: any) { await db.insert(items).values({ id: 'a' }) }",
      "repo.ts": "import { owners } from './schema'\nexport const repo = { async load(db: any) { return db.select().from(owners) } }",
    }, "import * as svc from './svc'\nimport { repo } from './repo'")
    expect(calls(flow?.steps).map((c) => c.fn)).toEqual(["svc.save", "repo.load"])
    expect(dbSteps(flow?.steps).map((s) => s.tables[0])).toEqual(["table:items", "table:owners"])
  })

  it("does not follow class instances or dynamic imports", async () => {
    const { flow } = await flowOf("await repo.save(db)\nconst m = await import('./svc')\nreturn c.json({})", {
      "svc.ts": "import { items } from './schema'\nexport async function save(db: any) { await db.insert(items).values({ id: 'a' }) }",
      "repo.ts": "import { items } from './schema'\nclass Repo { async save(db: any) { await db.insert(items).values({ id: 'a' }) } }\nexport const repo = new Repo()",
    }, "import { repo } from './repo'")
    expect(dbSteps(flow?.steps)).toEqual([])
  })

  it("drops calls with nothing to show (leaf noise) and keeps the ones that matter", async () => {
    const { flow } = await flowOf("pure(1)\nawait save(db)\nreturn c.json({})", {
      "svc.ts": "import { items } from './schema'\nexport const pure = (n: number) => n + 1\nexport async function save(db: any) { await db.insert(items).values({ id: 'a' }) }",
    }, "import { pure, save } from './svc'")
    expect(calls(flow?.steps).map((c) => c.fn)).toEqual(["save"])
  })

  it("the depth limit: deeper than 4 is a truncated call without children", async () => {
    const chain = Array.from({ length: 7 }, (_, i) => `export async function f${i}(db: any) { ${i < 6 ? `await f${i + 1}(db)` : "await db.delete(items)"} }`).join("\n")
    const { flow } = await flowOf("await f0(db)\nreturn c.json({})", { "chain.ts": `import { items } from './schema'\n${chain}` }, "import { f0 } from './chain'")
    const cs = calls(flow?.steps)
    expect(cs.map((c) => c.fn)).toEqual(["f0", "f1", "f2", "f3", "f4"])
    expect(cs[3]!.truncated).toBeUndefined()
    expect(cs[4]!.truncated).toBe(true)
    expect(cs[4]!.steps).toEqual([])
    expect(LOGIC_LIMITS.callDepth).toBe(4)
  })

  it("recursion is a call with recursive:true", async () => {
    const { flow } = await flowOf("await a(db)\nreturn c.json({})", {
      "rec.ts": "import { items } from './schema'\nexport async function a(db: any): Promise<void> { await db.delete(items); await b(db) }\nexport async function b(db: any): Promise<void> { await a(db) }",
    }, "import { a } from './rec'")
    const cs = calls(flow?.steps)
    expect(cs.map((c) => `${c.fn}${c.recursive ? "*" : ""}`)).toEqual(["a", "b", "a*"])
  })

  it("a shared service function is summarised once and inlined into every endpoint with its own ids", async () => {
    const files = {
      "schema.ts": FLOW_SCHEMA,
      "svc.ts": "import { items } from './schema'\nexport async function save(db: any) { await db.insert(items).values({ id: 'a' }) }",
      "routes.ts": "import { Hono } from 'hono'\nimport { save } from './svc'\nexport const r = new Hono()\nr.post('/a', async (c) => { await save(db); return c.json({}) })\nr.post('/b', async (c) => { await save(db); return c.json({}) })",
    }
    const { logic } = await extractMem(files)
    const [a, b] = logic.flows
    const ida = dbSteps(a!.steps)[0]!.id
    const idb = dbSteps(b!.steps)[0]!.id
    expect(ida).not.toBe(idb)
    expect(dbSteps(a!.steps)[0]).toMatchObject({ op: "insert", tables: ["table:items"] })
    expect(dbSteps(b!.steps)[0]).toMatchObject({ op: "insert", tables: ["table:items"] })
  })

  it("the node budget: a flow stops at 150 nodes and is marked truncated", async () => {
    const body = Array.from({ length: 200 }, (_, i) => `await db.delete(items).where(eq(items.id, '${i}'))`).join("\n")
    const { flow } = await flowOf(`${body}\nreturn c.json({})`)
    expect(allSteps(flow?.steps).length).toBeLessThanOrEqual(LOGIC_LIMITS.stepsPerFlow)
    expect(flow?.truncated).toBe(true)
  })

  it("the function budget: a project with 600 endpoints stays inside the byte cap, truncates and warns, never fails", async () => {
    const files: Record<string, string> = { "schema.ts": FLOW_SCHEMA }
    let routes = "import { Hono } from 'hono'\n"
    let svc = "import { items } from './schema'\n"
    for (let i = 0; i < 600; i++) {
      routes += `import { f${i} } from './svc${i}'\n`
      files[`svc${i}.ts`] = `import { items } from './schema'\nexport async function f${i}(db: any) { await db.select().from(items).where(eq(items.id, '${i}')) }`
    }
    routes += "export const r = new Hono()\n"
    for (let i = 0; i < 600; i++) routes += `r.get('/e${i}', async (c) => c.json(await f${i}(db)))\n`
    files["routes.ts"] = routes
    void svc
    const t0 = Date.now()
    const result = await extractMem(files)
    expect(Date.now() - t0).toBeLessThan(20_000)
    expect(result.logic.truncated).toBe(true)
    expect(result.logic.warnings.some((w) => /functions to summarise/.test(w))).toBe(true)
    expect(result.logic.flows.length).toBe(600)
    expect(Buffer.byteLength(JSON.stringify(result.logic))).toBeLessThan(LOGIC_LIMITS.flowsBytes)
  }, 60_000)
})

describe("flow: inputs and middleware", () => {
  it("an input recognised through a helper becomes an input step at its first use, once per place", async () => {
    const { flow } = await flowOf("const a = await parseJson(c, S)\nconst b = await parseJson(c, S)\nreturn c.json({})", {
      "validate.ts": "export async function parseJson(c: any, s: unknown) { return c.req.json() }\nexport const S = { parse: (x: unknown) => x }",
    }, "import { parseJson, S } from './validate'")
    expect(flow!.steps.filter((s) => s.kind === "input")).toHaveLength(1)
  })

  it("a middleware that cannot be resolved is one inexact middleware step", async () => {
    const files = {
      "schema.ts": FLOW_SCHEMA,
      "routes.ts": "import { Hono } from 'hono'\nexport const r = new Hono()\nconst mystery = (globalThis as any).mw()\nr.post('/x', mystery, async (c) => c.json({}))",
    }
    const { logic } = await extractMem(files)
    const mw = logic.flows[0]!.steps[0]!
    expect(mw).toMatchObject({ kind: "middleware", name: "mystery", role: "other", confidence: "inexact" })
    void FLOW_KEY
  })
})
