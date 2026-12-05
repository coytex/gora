import { Hono } from 'hono'
import { Queue } from 'bullmq'
import { db } from './db'
import { users } from './schema'

const orderCreated = new Queue('order-created')

export const app = new Hono()

app.get('/health', (c) => c.json({ ok: true }))

app.get('/orders/:id', (c) => c.json({ id: c.req.param('id') }))

app.post('/orders', async (c) => {
  const body = await c.req.json()
  const owners = await db.select().from(users)
  const res = await fetch(`${process.env.BILLING_URL}/charges`, { method: 'POST', body: JSON.stringify(body) })
  await orderCreated.add('created', body)
  return c.json({ owners, charge: await res.json() }, 201)
})
