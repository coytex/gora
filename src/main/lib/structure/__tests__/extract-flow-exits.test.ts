import { describe, expect, it } from "vitest"
import type { FlowStep } from "../../../../shared/structure"
import { allSteps, extractMem, flowOf, FLOW_KEY } from "./helpers"

const branches = (steps: readonly FlowStep[] | undefined) => allSteps(steps).filter((s): s is Extract<FlowStep, { kind: "branch" }> => s.kind === "branch")

describe("flow: exits and branches", () => {
  it("c.json(x, 4xx) under an if is a branch with a response exit; the path continues after it", async () => {
    const { flow } = await flowOf("const body = (await c.req.json()) as { id?: string }\nif (!body.id) return c.json({ error: 'bad' }, 400)\nawait db.delete(items)\nreturn c.json({})")
    const b = branches(flow?.steps)[0]!
    expect(b.cond).toBe("!body.id")
    expect(b.exit).toMatchObject({ status: 400, errorKind: "response", code: "bad" })
    expect(flow!.steps.map((s) => s.kind)).toEqual(["input", "branch", "db", "respond"])
    expect(flow!.outcomes).toEqual(expect.arrayContaining([expect.objectContaining({ status: 400, error: true }), expect.objectContaining({ status: 200, error: false })]))
  })

  it("{ status } form, c.status(N) before c.json, c.notFound() and c.text", async () => {
    const { flow } = await flowOf(
      "if (c.req.query('a')) return c.json({}, { status: 409 })\nif (c.req.query('b')) return c.notFound()\nif (c.req.query('c')) return c.text('no', 422)\nif (c.req.query('d')) { c.status(418); return c.json({}) }\nreturn c.json({})",
    )
    expect(branches(flow?.steps).map((b) => b.exit?.status)).toEqual([409, 404, 422, 418])
  })

  it("throw new HTTPException(N)", async () => {
    const { flow } = await flowOf("if (!c.req.query('a')) throw new HTTPException(403, { message: 'nope' })\nreturn c.json({})", {}, "import { HTTPException } from 'hono/http-exception'")
    expect(branches(flow?.steps)[0]!.exit).toMatchObject({ status: 403, errorKind: "HTTPException", message: "nope" })
  })

  it("a plain Error has no status: errorKind unknown, status null", async () => {
    const { flow } = await flowOf("if (!c.req.query('a')) throw new Error('boom')\nreturn c.json({})")
    expect(branches(flow?.steps)[0]!.exit).toEqual({ status: null, errorKind: "unknown", message: "boom" })
  })

  const ERRORS = {
    "apps/api/src/errors.ts": [
      "import { ERROR_HTTP_STATUS, type ErrorCode } from '@t/shared'",
      "export class AppError extends Error {",
      "  readonly status: number",
      "  constructor(readonly code: ErrorCode, message: string, readonly details?: unknown, status?: number) {",
      "    super(message)",
      "    this.status = status ?? ERROR_HTTP_STATUS[code] ?? 500",
      "  }",
      "}",
      "export const conflict = (message: string) => new AppError('conflict', message)",
      "export const notFound = (message = 'nf') => new AppError('not_found', message)",
    ].join("\n"),
    "packages/shared/package.json": JSON.stringify({ name: "@t/shared", main: "dist/index.js" }),
    "packages/shared/src/index.ts": "export * from './errors'",
    "packages/shared/src/errors.ts": "export type ErrorCode = 'conflict' | 'not_found' | 'teapot'\nexport const ERROR_HTTP_STATUS: Record<ErrorCode, number> = { conflict: 409, not_found: 404, teapot: 418 }",
    "apps/api/package.json": JSON.stringify({ name: "@t/api" }),
  }
  const route = (body: string) => ({
    ...ERRORS,
    "apps/api/src/schema.ts": "import { pgTable, uuid } from 'drizzle-orm/pg-core'\nexport const items = pgTable('items', { id: uuid('id').primaryKey() })",
    "apps/api/src/routes.ts": `import { Hono } from 'hono'\nimport { AppError, conflict, notFound } from './errors'\nexport const r = new Hono()\nr.post('/x', async (c) => {\n${body}\n})\n`,
  })

  it("AppError('code') resolves its status through the code->status registry of a workspace package", async () => {
    const { logic } = await extractMem(route("if (c.req.query('a')) throw new AppError('teapot', 'short')\nreturn c.json({})"))
    const b = branches(logic.flows.find((f) => f.key === FLOW_KEY)?.steps)[0]!
    expect(b.exit).toMatchObject({ status: 418, errorKind: "custom", code: "teapot", message: "short" })
  })

  it("an explicit status argument wins over the registry", async () => {
    const { logic } = await extractMem(route("if (c.req.query('a')) throw new AppError('teapot', 'x', undefined, 503)\nreturn c.json({})"))
    expect(branches(logic.flows[0]?.steps)[0]!.exit?.status).toBe(503)
  })

  it("helper factories (conflict(), notFound()) resolve to their literal code and its status", async () => {
    const { logic } = await extractMem(route("if (c.req.query('a')) throw conflict('dup')\nif (c.req.query('b')) throw notFound()\nreturn c.json({})"))
    const [a, b] = branches(logic.flows[0]?.steps)
    expect(a!.exit).toMatchObject({ status: 409, code: "conflict" })
    expect(b!.exit).toMatchObject({ status: 404, code: "not_found" })
  })

  it("an unknown code falls through the class's own default (500)", async () => {
    const { logic } = await extractMem(route("if (c.req.query('a')) throw new AppError('mystery' as never, 'x')\nreturn c.json({})"))
    expect(branches(logic.flows[0]?.steps)[0]!.exit).toMatchObject({ status: 500, errorKind: "custom", code: "mystery" })
  })

  it("an error class that carries no status leaves status null (custom) and the step inexact", async () => {
    const files = route("if (c.req.query('a')) throw new Weird('w1')\nreturn c.json({})")
    files["apps/api/src/errors.ts"] += "\nexport class Weird extends Error {}"
    files["apps/api/src/routes.ts"] = files["apps/api/src/routes.ts"]!.replace("{ AppError,", "{ Weird, AppError,")
    const { logic } = await extractMem(files)
    const b = branches(logic.flows[0]?.steps)[0]!
    expect(b.exit).toMatchObject({ status: null, errorKind: "custom", code: "w1" })
    expect(b.confidence).toBe("inexact")
  })

  it("a ternary status: the first is the exit, both are outcomes", async () => {
    const { flow } = await flowOf("if (c.req.query('a')) return c.json({}, c.req.query('b') ? 422 : 409)\nreturn c.json({})")
    expect(branches(flow?.steps)[0]!.exit?.status).toBe(422)
    expect(flow!.outcomes.map((o) => o.status)).toEqual(expect.arrayContaining([422, 409, 200]))
  })

  it("a guard that returns 2xx is a branch with a respond, not an exit", async () => {
    const { flow } = await flowOf("if (c.req.query('a')) return c.json({ cached: true }, 200)\nawait db.delete(items)\nreturn c.json({}, 201)")
    const b = branches(flow?.steps)[0]!
    expect(b.exit).toBeUndefined()
    expect(b.then.map((s) => s.kind)).toEqual(["respond"])
    expect(flow!.outcomes.every((o) => !o.error)).toBe(true)
  })

  it("a non-terminating if is kept only when it holds something that shows up", async () => {
    const { flow } = await flowOf("let n = 0\nif (c.req.query('a')) { n = 1 }\nif (c.req.query('b')) { await db.delete(items) } else { n = 2 }\nreturn c.json({ n })")
    const bs = branches(flow?.steps)
    expect(bs).toHaveLength(1)
    expect(bs[0]!.cond).toContain("'b'")
    expect(bs[0]!.then.some((s) => s.kind === "db")).toBe(true)
  })

  it("a catch clause that responds becomes a branch 'catch'; try itself emits nothing", async () => {
    const { flow } = await flowOf("try { await db.delete(items) } catch (e) { return c.json({ error: 'failed' }, 500) }\nreturn c.json({})")
    expect(flow!.steps.map((s) => s.kind)).toEqual(["db", "branch", "respond"])
    expect(branches(flow?.steps)[0]).toMatchObject({ cond: "catch", exit: { status: 500, code: "failed" } })
  })

  it("a switch is one branch", async () => {
    const { flow } = await flowOf("switch (c.req.query('k')) {\n case 'a': await db.delete(items); break\n case 'b': await db.delete(owners); break\n}\nreturn c.json({})")
    expect(branches(flow?.steps)[0]!.cond).toContain("switch")
  })
})
