import { Hono } from 'hono'

export const app = new Hono()

app.get('/health', (c) => c.json({ ok: true }))

app.post('/charges', async (c) => c.json({ charged: true }, 201))
