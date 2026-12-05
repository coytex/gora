import { Hono } from "hono"

const app = new Hono()
app.get("/api/invoices", (c) => c.json([]))
app.get("/api/users", (c) => c.json([]))
app.post("/api/users/:id/ban", (c) => c.json({ ok: true }))
export default app
