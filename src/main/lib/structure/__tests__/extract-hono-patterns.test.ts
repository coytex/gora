import { describe, expect, it } from "vitest"
import { byKey, extractMem } from "./helpers"

describe("common Hono patterns", () => {
  it("follows a handler factory and records a form body as inexact", async () => {
    const { items } = await extractMem({
      "a.ts": `
import { Hono } from 'hono'
const serve = (kind: string) => async (c: any) => {
  if (!kind) return c.notFound()
  return c.text('x', 206)
}
export const r = new Hono()
r.get('/media/:id', serve('thumb'))
r.post('/upload', async (c) => {
  const form = await c.req.formData()
  return c.json({ ok: true }, 201)
})
`,
    })
    const media = byKey(items, "endpoint:GET /media/{}")
    expect((media.details?.outputs ?? []).map((o) => o.status)).toEqual(expect.arrayContaining([206, 404]))
    const up = byKey(items, "endpoint:POST /upload")
    expect((up.details?.inputs ?? []).some((i) => i.in === "body" && i.inexact === true)).toBe(true)
  })
})
