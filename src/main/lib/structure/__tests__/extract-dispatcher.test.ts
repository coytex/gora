import { describe, expect, it } from "vitest"
import { templateOfRegex } from "../extract/dispatcher"
import { extractProject } from "../extract/project"
import type { DetectedUnit } from "../units"
import { endpoints, extractMem, hasLink, memFs } from "./helpers"

const pkg = (deps: Record<string, string>) => JSON.stringify({ name: "svc", dependencies: deps })
const names = (items: { name: string }[]) => items.map((i) => i.name).sort()

describe("hand-written dispatchers behind a Next.js catch-all", () => {
  const boards = {
    "package.json": pkg({ next: "15", "@prisma/client": "5" }),
    "prisma/schema.prisma": "model Board { id String @id }\nmodel Column { id String @id }\n",
    "src/app/boards/v1/[...slug]/route.ts": `import { handleBoards } from "@/server/boards/router"
async function handler(request: Request) { return (await handleBoards(request)) ?? new Response(null, { status: 404 }) }
export const GET = handler
export const POST = handler
export const PATCH = handler
export const DELETE = handler
`,
    "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["src/*"] } } }),
    "src/server/boards/router.ts": `import { prisma } from "@/lib/prisma"
function decodeSegments(pathname: string) { return pathname.split("/").filter(Boolean).map(decodeURIComponent) }
async function listColumns(boardId: string) { return Response.json(await prisma.column.findMany({ where: { boardId } })) }
async function patchColumn(request: Request, boardId: string, columnId: string) { return Response.json(await prisma.column.update({ where: { id: columnId }, data: {} })) }
async function removeColumn(boardId: string, columnId: string) { return Response.json(await prisma.column.delete({ where: { id: columnId } })) }
export async function handleBoards(request: Request): Promise<Response | null> {
  const pathname = new URL(request.url).pathname
  const segments = decodeSegments(pathname)
  if (segments[0] !== "boards" || segments[1] !== "v1") return null
  if (segments.length === 3 && segments[2] === "me" && request.method === "GET") {
    return Response.json({ me: true })
  }
  if (segments[2] !== "boards" || !segments[3]) throw new Error("nope")
  const boardId = segments[3]
  if (segments.length === 4 && request.method === "GET") {
    return Response.json(await prisma.board.findFirst({ where: { id: boardId } }))
  }
  if (segments.length === 5 && segments[4] === "columns" && request.method === "GET") return listColumns(boardId)
  if (segments.length === 5 && segments[4] === "columns" && request.method === "POST") {
    return Response.json(await prisma.column.create({ data: { boardId } }))
  }
  if (segments.length === 6 && segments[4] === "columns") {
    const columnId = segments[5]
    if (request.method === "PATCH") return patchColumn(request, boardId, columnId)
    if (request.method === "DELETE") return removeColumn(boardId, columnId)
  }
  return null
}
`,
  }

  it("rebuilds the endpoints under the mount path, with parameters named after their variables", async () => {
    const { items } = await extractMem(boards)
    expect(names(endpoints(items))).toEqual([
      "DELETE /boards/v1/boards/{boardId}/columns/{columnId}",
      "GET /boards/v1/boards/{boardId}",
      "GET /boards/v1/boards/{boardId}/columns",
      "GET /boards/v1/me",
      "PATCH /boards/v1/boards/{boardId}/columns/{columnId}",
      "POST /boards/v1/boards/{boardId}/columns",
    ])
    expect(endpoints(items).some((e) => /\{\.\.\./.test(e.path ?? ""))).toBe(false)
  })

  it("attributes the called handler so tables flow through, and inline branches link what they touch", async () => {
    const { items } = await extractMem(boards)
    expect(hasLink(items, "endpoint:PATCH /boards/v1/boards/{}/columns/{}", "writes", "table:column")).toBe(true)
    expect(hasLink(items, "endpoint:POST /boards/v1/boards/{}/columns", "writes", "table:column")).toBe(true)
    expect(hasLink(items, "endpoint:GET /boards/v1/boards/{}", "reads", "table:board")).toBe(true)
    expect(hasLink(items, "endpoint:GET /boards/v1/boards/{}/columns", "reads", "table:column")).toBe(true)
  })

  it("keeps the catch-all and says why when nothing can be read", async () => {
    const { items, warnings } = await extractMem({
      "package.json": pkg({ next: "15" }),
      "app/api/[...slug]/route.ts": "export async function GET(req: Request) { return globalThis.dynamicRouter(req) }\n",
    })
    expect(names(endpoints(items))).toEqual(["GET /api/{...slug}"])
    expect(warnings.join("\n")).toMatch(/built at run time/)
  })
})

describe("a dispatcher that passes the method and the path to sub-handlers", () => {
  const files = {
    "package.json": pkg({ next: "15" }),
    "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["src/*"] } } }),
    "src/app/api/[...slug]/route.ts": `import { handleApi } from "@/server/api-router"
export async function GET(req: Request, ctx: { params: Promise<{ slug: string[] }> }) { return handleApi("GET", (await ctx.params).slug, req) }
export async function POST(req: Request, ctx: { params: Promise<{ slug: string[] }> }) { return handleApi("POST", (await ctx.params).slug, req) }
export async function PATCH(req: Request, ctx: { params: Promise<{ slug: string[] }> }) { return handleApi("PATCH", (await ctx.params).slug, req) }
`,
    "src/server/api-router.ts": `import { handleSupport } from "./support"
const json = (v: unknown) => Response.json(v)
export async function handleApi(method: string, slug: string[], req: Request) {
  const path = slug.join("/")
  const support = await handleSupport(method, path, req)
  if (support) return support
  if (path === "health/live" && method === "GET") {
    return json({ status: "live" })
  }
  if ((path === "health" || path === "health/ready") && method === "GET") return json({ status: "ready" })
  if (path.startsWith("tickets/")) throw new Error("Gone 410")
  if (path === "auth/login" && method === "POST") {
    return json({ ok: true })
  }
  switch (method) {
    case "GET":
      if (path === "profile") return json({})
      break
    case "PATCH":
      if (path === "profile") return json({ saved: true })
      break
  }
  throw new Error("not found")
}
`,
    "src/server/support.ts": `const detail = /^\\/requests\\/([A-Za-z0-9_-]+)$/
export async function handleSupport(method: string, path: string, req: Request): Promise<Response | null> {
  if (path !== 'support' && !path.startsWith('support/')) return null
  const relative = path.slice('support'.length)
  if (method === 'GET' && relative === '/counts') return Response.json({})
  const m = detail.exec(relative)
  if (method === 'GET' && m) return Response.json({ id: m[1] })
  if (relative === '/settings' && (method === 'GET' || method === 'PATCH')) return Response.json({})
  throw new Error('Operation not found')
}
`,
  }

  it("follows the method and path into the sub-handlers, with regexes, slices, switches and method lists", async () => {
    const { items } = await extractMem(files)
    expect(names(endpoints(items))).toEqual([
      "GET /api/health",
      "GET /api/health/live",
      "GET /api/health/ready",
      "GET /api/profile",
      "GET /api/support/counts",
      "GET /api/support/requests/{id}",
      "GET /api/support/settings",
      "PATCH /api/profile",
      "PATCH /api/support/settings",
      "POST /api/auth/login",
    ])
  })

  it("does not report stubs that only throw or return null", async () => {
    const { items } = await extractMem(files)
    expect(names(endpoints(items)).some((n) => /tickets/.test(n))).toBe(false)
  })
})

describe("route tables, section guards and prefix-only branches", () => {
  const base = {
    "package.json": pkg({ next: "15" }),
    "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["src/*"] } } }),
    "src/app/api/[...slug]/route.ts": `import { handleApi } from "@/server/router"
export async function GET(req: Request, ctx: { params: Promise<{ slug: string[] }> }) { return handleApi("GET", (await ctx.params).slug, req) }
export async function POST(req: Request, ctx: { params: Promise<{ slug: string[] }> }) { return handleApi("POST", (await ctx.params).slug, req) }
`,
  }

  it("reads a table of { method, pattern } rows handed the path, under the prefix the dispatcher already narrowed", async () => {
    const { items } = await extractMem({
      ...base,
      "src/server/router.ts": `import { matchRoute } from "@/lib/routes"
export async function handleApi(method: string, slug: string[], req: Request) {
  const path = slug.join("/")
  if (path !== "news" && !path.startsWith("news/")) return null
  const relative = path.slice("news".length)
  const match = matchRoute(method, relative)
  if (!match) throw new Error("404 not found")
  return Response.json(match)
}
`,
      "src/lib/routes.ts": `const exact = (p: string) => new RegExp("^" + p + "$")
const ID = "[a-z0-9-]+"
export const ROUTES = [
  { method: "GET", pattern: exact("/articles"), route: "list" },
  { method: "GET", pattern: exact(\`/articles/(\${ID})\`), route: "one" },
  { method: "POST", pattern: exact("/articles"), route: "create" },
  { method: "DELETE", pattern: exact(\`/articles/(\${ID})\`), route: "remove" },
]
export function matchRoute(method: string, pathname: string) {
  for (const entry of ROUTES) { if (entry.method !== method) continue; const m = entry.pattern.exec(pathname); if (m) return { route: entry.route } }
  return null
}
`,
    })
    // POST and GET are exported by the Next route, DELETE is not: it is dropped
    expect(names(endpoints(items))).toEqual(["GET /api/news/articles", "GET /api/news/articles/{id}", "POST /api/news/articles"])
  })

  it("records a branch that only knows a two-segment prefix as likely, and not at all with one segment", async () => {
    const { items } = await extractMem({
      ...base,
      "src/server/router.ts": `export async function handleApi(method: string, slug: string[], req: Request) {
  const path = slug.join("/")
  if (path.startsWith("games/cases/") && method === "POST") return Response.json({ ok: true })
  if (path.startsWith("games/") && method === "GET") return Response.json({ ok: true })
  throw new Error("404 not found")
}
`,
    })
    const found = endpoints(items)
    expect(names(found)).toEqual(["POST /api/games/cases"])
    expect(found[0]!.confidence).toBe("likely")
  })

  it("names a parameter bound to a one-letter variable after what it is, not after the letter", async () => {
    const { items } = await extractMem({
      ...base,
      "src/server/router.ts": `export async function handleApi(method: string, slug: string[], req: Request) {
  const [a, b, c] = slug
  if (a === "items" && slug.length === 2 && method === "GET") return Response.json({ b })
  if (a === "items" && slug.length === 3 && c === "tags" && method === "POST") return Response.json({})
  throw new Error("404 not found")
}
`,
    })
    expect(names(endpoints(items))).toEqual(["GET /api/items/{id}", "POST /api/items/{id}/tags"])
  })
})

describe("regular expressions written for a path", () => {
  it("turns an anchored regex into literal and parameter segments", () => {
    expect(templateOfRegex("/^\\/requests\\/([A-Za-z0-9_-]+)$/")).toEqual([{ lit: "requests" }, { name: "id" }])
    expect(templateOfRegex("/^\\/a\\/(?<code>[^/]+)\\/b\\/?$/")).toEqual([{ lit: "a" }, { name: "code" }, { lit: "b" }])
    expect(templateOfRegex("/^\\/a\\/(x|y)?$/")).toBeNull()
  })
})

describe("plain JavaScript", () => {
  it("reads CommonJS routers mounted through require() and ESM .mjs files", async () => {
    const { items, stacks } = await extractMem({
      "package.json": pkg({ express: "4" }),
      "server.js": `const express = require("express")
const users = require("./routes/users")
const { admin } = require("./routes/admin")
const app = express()
app.use("/users", users)
app.use("/admin", admin)
app.use("/legacy", require("./routes/legacy"))
app.get("/health", (req, res) => res.json({ ok: true }))
module.exports = app
`,
      "routes/users.js": `const router = require("express").Router()
router.get("/", (req, res) => res.json([]))
router.post("/:id/ban", (req, res) => res.json({}))
module.exports = router
`,
      "routes/admin.js": `const { Router } = require("express")
const admin = Router()
admin.delete("/:id", (req, res) => res.json({}))
module.exports = { admin }
`,
      "routes/legacy.js": `const router = require("express").Router()
router.get("/ping", (req, res) => res.send("pong"))
module.exports = router
`,
      "esm/app.mjs": `import express from "express"
import { api } from "./api.mjs"
const app = express()
app.use("/v2", api)
`,
      "esm/api.mjs": `import { Router } from "express"
export const api = Router()
api.get("/things", (req, res) => res.json([]))
`,
    })
    expect(stacks).toContain("express")
    expect(names(endpoints(items))).toEqual([
      "DELETE /admin/{id}",
      "GET /health",
      "GET /legacy/ping",
      "GET /users",
      "GET /v2/things",
      "POST /users/{id}/ban",
    ])
  })

  it("reads Next.js route handlers and dispatchers written in .js", async () => {
    const { items } = await extractMem({
      "package.json": pkg({ next: "15" }),
      "app/api/ping/route.js": "export async function GET() { return Response.json({}) }\n",
      "app/api/[...slug]/route.js": `import { dispatch } from "../../../lib/dispatch.js"
export async function POST(req) { return dispatch(req) }
`,
      "lib/dispatch.js": `export function dispatch(req) {
  const segments = new URL(req.url).pathname.split("/").filter(Boolean)
  if (segments[0] === "api" && segments[1] === "echo" && req.method === "POST") return Response.json({})
  return null
}
`,
    })
    expect(names(endpoints(items))).toEqual(["GET /api/ping", "POST /api/echo"])
  })

  it("skips minified and bundled files, whatever their folder or name", async () => {
    const long = `${"var a=1;".repeat(800)}\n`
    const { items, warnings } = await extractMem({
      "package.json": pkg({ express: "4" }),
      "app.js": "const express = require('express')\nconst app = express()\napp.get('/real', (req, res) => res.json({}))\n",
      "vendor-bundle.js": `const express = require('express');app.get('/bundled', (req, res) => res.json({}));${long}`,
      "lib/x.min.js": "app.get('/min', function(){})\n",
      "src/odd.js": `const express = require('express');\n${long}app.get('/odd', (req, res) => res.json({}))\n`,
    })
    expect(names(endpoints(items))).toEqual(["GET /real"])
    expect(warnings.join("\n")).toMatch(/minified or bundled/)
  })
})

describe("the service row of a catch-all that could not be read", () => {
  const unit = (key: string, dir: string): DetectedUnit => ({ key, name: key, dir, runtime: "node", stacks: ["next"], recognised: false, source: "manifest", env: {}, dbServices: [], dbVars: [], size: 10 })
  it("flags the service and writes why on the catch-all item; a service whose dispatcher was read has neither", async () => {
    const files = {
      "dyn/package.json": pkg({ next: "15" }),
      "dyn/app/api/[...slug]/route.ts": "export async function GET(req: Request) { return globalThis.dynamicRouter(req) }\n",
      "ok/package.json": pkg({ next: "15" }),
      "ok/app/api/[...slug]/route.ts": "import { go } from './go'\nexport async function GET(req: Request) { return go(req) }\n",
      "ok/app/api/[...slug]/go.ts": "export function go(req: Request) { const s = new URL(req.url).pathname.split('/').filter(Boolean); if (s[0] === 'api' && s[1] === 'ping' && s.length === 2) return Response.json({}); return null }\n",
    }
    const detection = { units: [unit("dyn", "dyn"), unit("ok", "ok")], libraries: [], composeServices: [], composeFile: null, seen: [] }
    const r = await extractProject({ root: "/mem", fs: memFs("/mem", files), detection, t: (k: string) => k })
    expect(r.units?.find((u) => u.key === "dyn")?.dynamicRoutes).toBe(true)
    expect(r.units?.find((u) => u.key === "ok")?.dynamicRoutes).toBeUndefined()
    const catchAll = r.items.find((i) => i.kind === "endpoint" && i.unit === "dyn")
    expect(catchAll?.path).toBe("/api/{...slug}")
    expect(catchAll?.summary).toBe("structure.units.dynamicRoutes")
    expect(r.items.filter((i) => i.kind === "endpoint" && i.unit === "ok").map((i) => i.name)).toEqual(["GET /api/ping"])
  })
})

describe("review fixes: word sets, path lists, answered paths, JS params, plugins without an import", () => {
  const nextCatchAll = (extra: Record<string, string>, router: string, ext = "ts") => ({
    "package.json": pkg({ next: "15" }),
    [`app/api/[...slug]/route.${ext}`]: `import { route } from "../../../router"\nexport async function GET(request, ctx) { return route(request, ctx.params) }\nexport async function POST(request, ctx) { return route(request, ctx.params) }\n`,
    [`router.${ext}`]: router,
    ...extra,
  })
  it("a regex with (a|b|c) is one route per word, not a parameter", async () => {
    const { items } = await extractMem(nextCatchAll({}, `export async function route(request, params) {
  const path = (await params).slug.join("/")
  const m = path.match(/^goals\\/([^/]+)\\/(achieve|archive)$/)
  if (m && request.method === "POST") return Response.json({ id: m[1] })
  return null
}
`))
    expect(names(endpoints(items))).toEqual(["POST /api/goals/{id}/achieve", "POST /api/goals/{id}/archive"])
    expect(templateOfRegex("/^a\\/(x|y)\\/([^/]+)$/")).toEqual([{ lit: "a" }, { alts: ["x", "y"] }, { name: "id" }])
  })
  it("[..].includes(path) lists routes; a section that answers and returns does not leak its paths into what follows", async () => {
    const { items } = await extractMem(nextCatchAll({}, `export async function route(request, params) {
  const path = (await params).slug.join("/")
  if (!["docs/a", "docs/public/a"].includes(path)) return null
  if (path.startsWith("docs/public/")) {
    if (request.method !== "GET") throw new Error("405")
    return Response.json({ public: true })
  }
  if (request.method === "POST") return Response.json({ ok: 1 })
  return Response.json({ list: 1 })
}
`))
    expect(names(endpoints(items))).toEqual(["GET /api/docs/a", "GET /api/docs/public/a", "POST /api/docs/a"])
  })
  it("a prefix branch that goes on reading the path, or tests something computed from it, is not reported as a route of its own", async () => {
    const { items } = await extractMem(nextCatchAll({}, `export async function route(request, params) {
  const path = (await params).slug.join("/")
  if (!path.startsWith("things/")) return null
  const route = "/api/" + path
  if (route === CONSTS.one && request.method === "GET") return Response.json({})
  return null
}
const CONSTS = { one: "/api/things/one" }
`))
    expect(endpoints(items).filter((i) => i.confidence === "likely")).toEqual([])
    expect(endpoints(items).map((i) => i.path)).not.toContain("/api/things")
  })
  it("plain JavaScript: { slug } of the Next params binds the rest of the path under the mount, a local named segments is not guessed", async () => {
    const { items } = await extractMem(nextCatchAll({}, `export async function route(request, { slug }) {
  const segments = await slug
  if (segments[0] === "orders" && segments.length === 2 && request.method === "POST") return Response.json({ id: segments[1] })
  return new Response("nope", { status: 404 })
}
`, "js"))
    expect(names(endpoints(items))).toEqual(["POST /api/orders/{id}"])
  })
  it("a Fastify plugin in plain JavaScript that never imports the framework is read once it is registered", async () => {
    const { items } = await extractMem({
      "package.json": pkg({ fastify: "4" }),
      "server.js": "const Fastify = require('fastify')\nconst f = Fastify()\nf.register(require('./plugin'), { prefix: '/p' })\n",
      "plugin.js": "module.exports = async function (app) { app.post('/things', async () => 1) }\n",
    })
    expect(names(endpoints(items))).toEqual(["POST /p/things"])
  })
})
