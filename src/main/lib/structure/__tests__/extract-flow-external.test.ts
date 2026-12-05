import { describe, expect, it } from "vitest"
import type { FlowStep } from "../../../../shared/structure"
import { allSteps, byKey, extractMem, flowOf, FLOW_KEY, FLOW_SCHEMA, hasLink } from "./helpers"

const ext = (steps: readonly FlowStep[] | undefined) => allSteps(steps).filter((s): s is Extract<FlowStep, { kind: "external" }> => s.kind === "external")
const pubs = (steps: readonly FlowStep[] | undefined) => allSteps(steps).filter((s) => s.kind === "publish")

describe("flow: external calls", () => {
  it("fetch with a literal host", async () => {
    const { flow, items } = await flowOf("await fetch('https://api.pay.example/v1/charge', { method: 'POST' })\nreturn c.json({})")
    expect(ext(flow?.steps)[0]).toMatchObject({ service: "service:api-pay-example", client: "fetch", httpMethod: "POST", hostKnown: true, urlTemplate: "https://api.pay.example/v1/charge" })
    expect(hasLink(items, FLOW_KEY, "calls", "service:api-pay-example")).toBe(true)
  })

  it("an env host gives a service named after the variable, hostKnown false", async () => {
    const { flow, items } = await flowOf("await fetch(`${process.env.PAY_URL}/charge`, { method: 'POST' })\nreturn c.json({})")
    expect(ext(flow?.steps)[0]).toMatchObject({ service: "service:pay-url", hostKnown: false, httpMethod: "POST" })
    expect(byKey(items, "service:pay-url")).toMatchObject({ kind: "service", name: "PAY_URL" })
    expect(hasLink(items, FLOW_KEY, "calls", "service:pay-url")).toBe(true)
  })

  it("an unknown host emits no step but keeps a warning", async () => {
    const { flow, logic } = await flowOf("const u = c.req.query('u') as string\nawait fetch(u)\nreturn c.json({})")
    expect(ext(flow?.steps)).toEqual([])
    expect(logic.warnings.some((w) => /unknown host/.test(w))).toBe(true)
  })

  it("an axios.create instance with a baseURL", async () => {
    const { flow } = await flowOf("await api.get('/things')\nawait api.post('/things', {})\nreturn c.json({})", {
      "client.ts": "import axios from 'axios'\nexport const api = axios.create({ baseURL: 'https://svc.example.com/v2' })",
    }, "import { api } from './client'")
    expect(ext(flow?.steps).map((s) => `${s.httpMethod} ${s.urlTemplate}`)).toEqual(["GET https://svc.example.com/v2/things", "POST https://svc.example.com/v2/things"])
    expect(ext(flow?.steps)[0]!.client).toBe("axios")
  })

  it("an SDK: new Stripe() from an installed package becomes a service of kind sdk", async () => {
    const { flow, items } = await flowOf("await stripe.customers.create({})\nreturn c.json({})", {
      "pay.ts": "import Stripe from 'stripe'\nexport const stripe = new Stripe('k')",
    }, "import { stripe } from './pay'")
    expect(ext(flow?.steps)[0]).toMatchObject({ service: "service:stripe", client: "sdk", hostKnown: false })
    expect(byKey(items, "service:stripe").details).toMatchObject({ serviceKind: "sdk" })
    expect(hasLink(items, FLOW_KEY, "calls", "service:stripe")).toBe(true)
  })

  it("the denylist: hono, zod, drizzle drivers and queue libraries are not services", async () => {
    const { flow, items } = await flowOf("await pool.query('select 1')\nawait z.parse(1)\nreturn c.json({})", {
      "infra.ts": "import { Pool } from 'pg'\nimport { z } from 'zod'\nexport const pool = new Pool()\nexport const zz = new z.ZodString()",
    }, "import { pool } from './infra'\nconst z = { parse(x: unknown) { return x } }")
    expect(ext(flow?.steps)).toEqual([])
    expect(items.filter((i) => i.kind === "service")).toEqual([])
  })

  it("evalUrl follows an API_ROUTES-style registry through members and template-returning arrows", async () => {
    const { flow } = await flowOf("await fetch(`${BASE}${API_ROUTES.order('1')}`, { method: 'GET' })\nreturn c.json({})", {
      "routes-registry.ts": "export const API_ROUTES = { order: (id: string) => `/api/orders/${id}` } as const\nexport const BASE = 'https://orders.example.org'",
    }, "import { API_ROUTES, BASE } from './routes-registry'")
    expect(ext(flow?.steps)[0]).toMatchObject({ service: "service:orders-example-org", urlTemplate: "https://orders.example.org/api/orders/1" })
  })
})

describe("flow: queues and events", () => {
  const files = (code: string, imports: string) => ({
    "schema.ts": FLOW_SCHEMA,
    "q.ts": `${imports}\n${code}`,
    "routes.ts": "import { Hono } from 'hono'\nimport { q } from './q'\nimport { items } from './schema'\nexport const r = new Hono()\nr.post('/x', async (c) => { await q.publishIt(); return c.json({}) })",
  })

  it("BullMQ: new Queue('name') then q.add() publishes; new Worker consumes with a worker flow", async () => {
    const result = await extractMem({
      "schema.ts": FLOW_SCHEMA,
      "queue.ts": "import { Queue, Worker } from 'bullmq'\nimport { items } from './schema'\nconst emails = new Queue('emails')\nexport async function send() { await emails.add('welcome', {}) }\nnew Worker('emails', async (job) => { await db.delete(items) })",
      "routes.ts": "import { Hono } from 'hono'\nimport { send } from './queue'\nexport const r = new Hono()\nr.post('/x', async (c) => { await send(); return c.json({}) })",
    })
    const flow = result.logic.flows.find((f) => f.key === FLOW_KEY)
    expect(pubs(flow?.steps)[0]).toMatchObject({ kind: "publish", queue: "queue:emails" })
    expect(byKey(result.items, "queue:emails")).toMatchObject({ kind: "queue", details: { queueKind: "queue" } })
    expect(hasLink(result.items, FLOW_KEY, "publishes", "queue:emails")).toBe(true)
    const worker = result.logic.flows.find((f) => f.key === "worker:queue:emails")
    expect(worker?.entry).toEqual({ kind: "consumer", queue: "queue:emails" })
    expect(allSteps(worker?.steps).some((s) => s.kind === "db")).toBe(true)
    expect(result.logic.edges.some((e) => e.from === "queue:emails" && e.relation === "consumes")).toBe(true)
    expect(result.logic.edges.some((e) => e.to === "queue:emails" && e.relation === "publishes")).toBe(true)
  })

  it("pg-boss send(), kafkajs producer.send({topic}), amqplib sendToQueue(), EventEmitter emit()", async () => {
    const result = await extractMem(files(
      [
        "const boss = new PgBoss('x')",
        "const kafka = new Kafka({})\nconst producer = kafka.producer()",
        "const bus = new EventEmitter()",
        "export const q = { async publishIt() {",
        "  await boss.send('jobs', {})",
        "  await producer.send({ topic: 'events', messages: [] })",
        "  await (globalThis as any).ch.sendToQueue('legacy', Buffer.from(''))",
        "  bus.emit('done')",
        "} }",
      ].join("\n"),
      "import PgBoss from 'pg-boss'\nimport { Kafka } from 'kafkajs'\nimport { EventEmitter } from 'node:events'",
    ))
    const flow = result.logic.flows.find((f) => f.key === FLOW_KEY)
    // the helper is an object-literal member: followed
    expect(pubs(flow?.steps).map((s) => (s.kind === "publish" ? s.queue : ""))).toEqual(["queue:jobs", "queue:events", "queue:legacy", "queue:done"])
    expect(byKey(result.items, "queue:events").details).toMatchObject({ queueKind: "topic" })
    expect(byKey(result.items, "queue:done").details).toMatchObject({ queueKind: "event" })
  })

  it("a queue name that is not a constant gives no step and a warning", async () => {
    const result = await extractMem({
      "schema.ts": FLOW_SCHEMA,
      "routes.ts": "import { Hono } from 'hono'\nimport { Queue } from 'bullmq'\nexport const r = new Hono()\nr.post('/x', async (c) => { const q = new Queue(c.req.query('n') as string); await q.add('a', {}); return c.json({}) })",
    })
    expect(pubs(result.logic.flows[0]?.steps)).toEqual([])
    expect(result.logic.warnings.some((w) => /queue name is not a constant/.test(w))).toBe(true)
  })
})
