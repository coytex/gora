import { describe, expect, it } from "vitest"
import { byKey, endpoints, extractMem, hasLink, tables } from "./helpers"

const pkg = (deps: Record<string, string>, name = "svc") => JSON.stringify({ name, dependencies: deps })
const names = (items: { name: string }[]) => items.map((i) => i.name).sort()

describe("Next.js routes", () => {
  it("reads app router route handlers: groups dropped, dynamic and catch-all segments, exported methods", async () => {
    const { items, stacks } = await extractMem({
      "package.json": pkg({ next: "15" }),
      "src/app/api/users/[id]/route.ts": "export async function GET() { return Response.json({}) }\nexport const POST = async () => new Response()\nexport const runtime = 'nodejs'\n",
      "src/app/(site)/feed.xml/route.ts": "export const GET = () => new Response('')\n",
      "src/app/api/[...slug]/route.ts": "async function h() { return new Response() }\nexport const GET = h\nexport const DELETE = h\n",
      "src/app/page.tsx": "export default function Page() { return null }\n",
    })
    expect(names(endpoints(items))).toEqual(["DELETE /api/{...slug}", "GET /api/users/{id}", "GET /api/{...slug}", "GET /feed.xml", "POST /api/users/{id}"])
    expect(stacks).toContain("next")
    const one = byKey(items, "endpoint:GET /api/users/{}")
    expect(one.details?.inputs?.[0]).toMatchObject({ in: "params", fields: [{ name: "id" }] })
    expect(one.evidence[0]!.file).toBe("src/app/api/users/[id]/route.ts")
  })

  it("reads pages/api with the methods the handler checks", async () => {
    const { items } = await extractMem({
      "package.json": pkg({ next: "14" }),
      "pages/api/hello.ts": "export default function handler(req: any, res: any) { if (req.method === 'POST') return res.json({}); res.status(405).end() }\n",
      "pages/api/orders/index.ts": "export default function handler(req: any, res: any) { res.json([]) }\n",
    })
    expect(names(endpoints(items))).toEqual(["GET /api/orders", "POST /api/hello"])
  })

  it("ignores route.ts outside a Next.js package", async () => {
    const { items } = await extractMem({ "package.json": pkg({ hono: "4" }), "app/x/route.ts": "export const GET = () => 1\n" })
    expect(endpoints(items)).toHaveLength(0)
  })
})

describe("Express and Fastify", () => {
  it("composes prefixes through app.use(prefix, router()) and reads app.route chains", async () => {
    const { items, stacks } = await extractMem({
      "src/app.ts": `import express from 'express'
import { apiRouter } from './routes'
export function build() {
  const app = express()
  app.use(express.json())
  app.use('/api/v1', apiRouter())
  app.get('/api/v1/invoices/:id/qr.svg', async (req, res) => res.send('x'))
  app.route('/ping').get(h).post(h)
  app.get('env')
  return app
}
function h(req: any, res: any) { res.json({}) }
`,
      "src/routes.ts": `import { Router } from 'express'
import { requireAdmin } from './auth'
export function apiRouter() {
  const router = Router()
  router.get('/health', (_req, res) => res.json({ ok: true }))
  router.post('/invoices/:id/select', requireAdmin, async (req, res) => res.json({}))
  router.use('/admin', adminRouter())
  return router
}
function adminRouter() {
  const r = Router()
  r.get('/config', (_q, s) => s.json({}))
  return r
}
`,
    })
    expect(names(endpoints(items))).toEqual([
      "GET /api/v1/admin/config", "GET /api/v1/health", "GET /api/v1/invoices/{id}/qr.svg", "GET /ping", "POST /api/v1/invoices/{id}/select", "POST /ping",
    ])
    expect(byKey(items, "endpoint:POST /api/v1/invoices/{}/select").details?.middleware).toEqual(["requireAdmin"])
    expect(stacks).toContain("express")
  })

  it("composes Fastify plugins registered with a prefix, also inline and through route()", async () => {
    const { items, stacks } = await extractMem({
      "src/server.ts": `import fastify from 'fastify'
import ticketRoutes from './tickets'
export async function build() {
  const app = fastify()
  app.get('/metrics', async () => 'm')
  await app.register(ticketRoutes, { prefix: '/api/tickets' })
  await app.register(async (scope) => {
    scope.post('/client-errors', async () => ({}))
  }, { prefix: '/obs' })
  app.route({ method: ['GET', 'POST'], url: '/multi', handler: async () => ({}) })
  return app
}
`,
      "src/tickets.ts": `import type { FastifyInstance } from 'fastify'
export default async function ticketRoutes(app: FastifyInstance) {
  app.get('/', async () => [])
  app.get<{ Params: { id: string } }>('/:id', async () => ({}))
  app.delete('/:id', async () => ({}))
}
`,
    })
    expect(names(endpoints(items))).toEqual(["DELETE /api/tickets/{id}", "GET /api/tickets", "GET /api/tickets/{id}", "GET /metrics", "GET /multi", "POST /multi", "POST /obs/client-errors"])
    expect(stacks).toContain("fastify")
  })

  it("does not read .get('/x') calls of a file that uses no server framework", async () => {
    const { items } = await extractMem({ "a.ts": "const cache = new Map<string, string>()\ncache.get('/x')\nconst h = new Headers()\nh.get('/y')\n" })
    expect(endpoints(items)).toHaveLength(0)
  })

  it("links a handler to the tables it touches (Prisma client calls)", async () => {
    const { items } = await extractMem({
      "prisma/schema.prisma": `model User {\n  id Int @id\n  email String @unique\n}\nmodel Post {\n  id Int @id\n  authorId Int\n  author User @relation(fields: [authorId], references: [id])\n}\n`,
      "src/app.ts": `import express from 'express'
import { prisma } from './db'
const app = express()
app.get('/users', async (_q, res) => res.json(await prisma.user.findMany()))
app.post('/posts', async (q, res) => res.json(await prisma.post.create({ data: q.body })))
`,
      "src/db.ts": "export const prisma: any = {}\n",
    })
    expect(hasLink(items, "endpoint:GET /users", "reads", "table:user")).toBe(true)
    expect(hasLink(items, "endpoint:POST /posts", "writes", "table:post")).toBe(true)
  })
})

describe("NestJS, tRPC, socket.io", () => {
  it("reads controllers with the global prefix", async () => {
    const { items, stacks } = await extractMem({
      "src/main.ts": "app.setGlobalPrefix('api')\n",
      "src/cats.controller.ts": `import { Controller, Get, Post, Param, Body } from '@nestjs/common'
@Controller('cats')
export class CatsController {
  @Get() list() { return [] }
  @Get(':id') one(@Param('id') id: string) { return {} }
  @Post() create(@Body() dto: CreateCatDto) { return dto }
}
`,
    })
    expect(names(endpoints(items))).toEqual(["GET /api/cats", "GET /api/cats/{id}", "POST /api/cats"])
    expect(byKey(items, "endpoint:POST /api/cats").details?.inputs?.[0]).toMatchObject({ in: "body", schemaRef: "CreateCatDto" })
    expect(stacks).toContain("nestjs")
  })

  it("reads nested tRPC routers as /trpc/<path> with GET for queries and POST for mutations", async () => {
    const { items, stacks } = await extractMem({
      "src/trpc.ts": `import { initTRPC } from '@trpc/server'
const t = initTRPC.create()
export const router = t.router
export const publicProcedure = t.procedure
`,
      "src/app.ts": `import { router, publicProcedure } from './trpc'
const userRouter = router({
  list: publicProcedure.query(() => []),
  create: publicProcedure.input(z.object({ name: z.string() })).mutation(() => ({})),
})
export const appRouter = router({ user: userRouter, health: publicProcedure.query(() => 'ok') })
`,
    })
    expect(names(endpoints(items))).toEqual(["GET /trpc/health", "GET /trpc/user.list", "POST /trpc/user.create"])
    expect(stacks).toContain("trpc")
  })

  it("reads socket.io events (not the lifecycle ones) as event items", async () => {
    const { items, stacks } = await extractMem({
      "src/io.ts": `import { Server } from 'socket.io'
const io = new Server(3000)
io.on('connection', (socket) => {
  socket.on('typing', () => {})
  socket.on('join', () => {})
  socket.on('disconnect', () => {})
})
`,
    })
    const events = items.filter((i) => i.kind === "queue")
    expect(names(events)).toEqual(["socket: join", "socket: typing"])
    expect(events[0]!.details?.queueKind).toBe("event")
    expect(stacks).toContain("socket.io")
  })
})

describe("Prisma schemas", () => {
  const schema = `generator client { provider = "prisma-client-js" }
enum Role { USER ADMIN }
model User {
  id        Int      @id @default(autoincrement())
  email     String   @unique
  role      Role     @default(USER)
  bio       String?
  posts     Post[]
  createdAt DateTime @default(now()) @map("created_at")
  @@map("users")
}
model Post {
  id       Int  @id
  authorId Int  @map("author_id")
  author   User @relation(fields: [authorId], references: [id])
  tags     String[]
  @@index([authorId])
  @@unique([id, authorId])
}
`
  it("reads models as tables: columns, keys, enums, foreign keys, indexes and relations", async () => {
    const { items, stacks } = await extractMem({ "prisma/schema.prisma": schema })
    expect(tables(items).map((t) => t.name).sort()).toEqual(["Post", "users"])
    const users = byKey(items, "table:users")
    const cols = users.details!.columns!
    expect(cols.find((c) => c.name === "id")).toMatchObject({ type: "number", primaryKey: true, optional: true })
    expect(cols.find((c) => c.name === "email")).toMatchObject({ unique: true })
    expect(cols.find((c) => c.name === "role")).toMatchObject({ type: "enum", enum: ["USER", "ADMIN"] })
    expect(cols.find((c) => c.name === "bio")).toMatchObject({ nullable: true })
    expect(cols.some((c) => c.name === "created_at")).toBe(true)
    expect(cols.some((c) => c.name === "posts")).toBe(false)
    expect(users.details?.relations).toEqual([{ to: "Post", kind: "many" }])
    const post = byKey(items, "table:post")
    expect(post.details?.columns?.find((c) => c.name === "author_id")?.ref).toBe("users.id")
    expect(post.details?.columns?.find((c) => c.name === "tags")?.type).toBe("array")
    expect(post.details?.indexes).toEqual([{ columns: ["author_id"] }, { columns: ["id", "author_id"], unique: true }])
    expect(post.details?.relations).toEqual([{ to: "users", kind: "fk", via: "author_id" }])
    expect(post.evidence[0]).toMatchObject({ file: "prisma/schema.prisma", symbol: "Post" })
    expect(stacks).toContain("prisma")
  })

  it("reads a multi-file schema folder and ignores views", async () => {
    const { items } = await extractMem({
      "prisma/schema/a.prisma": "model A {\n  id Int @id\n}\n",
      "prisma/schema/b.prisma": "model B {\n  id Int @id\n  aId Int\n  a A @relation(fields: [aId], references: [id])\n}\nview V {\n  id Int\n}\n",
    })
    expect(tables(items).map((t) => t.name).sort()).toEqual(["A", "B"])
  })
})

describe("routers passed around", () => {
  const deps = JSON.stringify({ name: "svc", dependencies: { express: "4", fastify: "4", hono: "4" } })
  it("Express: a router variable inside a function keeps its own mount prefix", async () => {
    const { items } = await extractMem({
      "package.json": deps,
      "src/app.ts": `import express from 'express'
export function build() {
  const app = express()
  const api = express.Router()
  api.get('/users', (_q, s) => s.json([]))
  app.get('/health', (_q, s) => s.json({}))
  app.use('/api/v1', api)
  return app
}
`,
    })
    expect(names(endpoints(items))).toEqual(["GET /api/v1/users", "GET /health"])
  })

  it("Express: a helper that registers routes on the router it is given is mounted where the caller mounts that router", async () => {
    const { items } = await extractMem({
      "package.json": deps,
      "src/app.ts": `import express from 'express'
import { registerUsers } from './users'
const app = express()
const api = express.Router()
registerUsers(api)
app.use('/api', api)
`,
      "src/users.ts": "import type { Router } from 'express'\nexport function registerUsers(r: Router) { r.get('/users', (_q: any, s: any) => s.json([])) }\n",
    })
    expect(names(endpoints(items))).toEqual(["GET /api/users"])
  })

  it("Fastify: the same helper called on the app and inside a prefixed plugin gives both paths", async () => {
    const { items } = await extractMem({
      "package.json": deps,
      "src/app.ts": `import fastify from 'fastify'
import { registerUsers } from './users'
const app = fastify()
registerUsers(app)
app.register(async (s) => { registerUsers(s) }, { prefix: '/v2' })
`,
      "src/users.ts": "import type { FastifyInstance } from 'fastify'\nexport function registerUsers(r: FastifyInstance) { r.get('/users', async () => []) }\n",
    })
    expect(names(endpoints(items))).toEqual(["GET /users", "GET /v2/users"])
  })

  it("Hono: a function that takes a router as a parameter is mounted where the caller mounts the router", async () => {
    const { items } = await extractMem({
      "package.json": deps,
      "src/app.ts": `import { Hono } from 'hono'
import { register } from './r'
const app = new Hono()
const api = new Hono()
register(api)
app.route('/api/v1', api)
export default app
`,
      "src/r.ts": "import type { Hono } from 'hono'\nexport function register(a: Hono) { a.get('/x', (c) => c.json({})) }\n",
    })
    expect(names(endpoints(items))).toEqual(["GET /api/v1/x"])
  })

  it("Next.js: a method exported as a 405 stub is not an endpoint", async () => {
    const { items } = await extractMem({
      "package.json": JSON.stringify({ name: "svc", dependencies: { next: "15" } }),
      "app/media/[id]/route.ts": "const notAllowed = () => new Response('no', { status: 405 })\nexport async function GET() { return new Response('x') }\nexport const POST = notAllowed, DELETE = notAllowed\n",
    })
    expect(names(endpoints(items))).toEqual(["GET /media/{id}"])
  })
})
