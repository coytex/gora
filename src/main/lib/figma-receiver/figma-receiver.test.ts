import { request } from "node:http"
import { afterEach, describe, expect, it } from "vitest"
import type { FigmaReceived, FigmaReceiverClosed } from "../../../shared/figma-import"
import { codesMatch, createFigmaReceiver, newCode, splitExport } from "./index"

const PNG_B64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString("base64")
const goodFile = () => JSON.stringify({
  name: "Test", document: { type: "DOCUMENT", children: [{ type: "CANVAS", children: [{ type: "FRAME", name: "Home" }, { type: "TEXT" }] }] },
  gora: { images: { abc123: { mimeType: "image/png", base64: PNG_B64, size: 7 } }, renders: { "1:2": { base64: PNG_B64 } } },
})

interface Reply { status: number; headers: Record<string, unknown>; body: string }
function call(port: number, opts: { method?: string; path?: string; headers?: Record<string, string>; body?: string | Buffer; host?: string }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method: opts.method ?? "POST", path: opts.path ?? "/gora-figma/v1/upload", headers: { host: opts.host ?? `127.0.0.1:${port}`, ...(opts.headers ?? {}) } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (c) => chunks.push(c as Buffer))
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString() }))
    })
    req.on("error", reject)
    req.end(opts.body)
  })
}
const json = { "content-type": "application/json" }

let open: ReturnType<typeof createFigmaReceiver> | null = null
afterEach(() => { open?.stop(); open = null })
function make(extra: Partial<Parameters<typeof createFigmaReceiver>[0]> = {}) {
  const got: FigmaReceived[] = []
  const closed: FigmaReceiverClosed[] = []
  const r = createFigmaReceiver({ ports: [0], onReceived: (p) => got.push(p), onClosed: (c) => closed.push(c), ...extra })
  open = r
  return { r, got, closed }
}
const plain = (code: string) => code.replace("-", "")

describe("figma receiver", () => {
  it("codes: 8 unambiguous characters, compared without leaking length", () => {
    const c = newCode()
    expect(c).toMatch(/^[A-HJKMNP-Z2-9]{8}$/)
    expect(codesMatch(c, c)).toBe(true)
    expect(codesMatch(c, `${c}A`)).toBe(false)
  })

  it("answers a ping from the plugin (origin null) with CORS for a null origin and the private-network header", async () => {
    const { r } = make()
    const { port } = await r.start()
    const pre = await call(port, { method: "OPTIONS", headers: { origin: "null", "access-control-request-method": "POST", "access-control-request-private-network": "true" } })
    expect(pre.status).toBe(204)
    expect(pre.headers["access-control-allow-origin"]).toBe("*")
    expect(pre.headers["access-control-allow-private-network"]).toBe("true")
    const ping = await call(port, { method: "GET", path: "/gora-figma/v1/ping", headers: { origin: "null" } })
    expect(JSON.parse(ping.body)).toEqual({ app: "gora", ready: true })
  })

  it("takes one upload with the right code, splits media out, then closes", async () => {
    const { r, got, closed } = make()
    const { port, code } = await r.start()
    expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/)
    const res = await call(port, { headers: { ...json, origin: "null", "x-gora-code": plain(code) }, body: goodFile() })
    expect(res.status).toBe(200)
    expect(JSON.parse(res.body)).toMatchObject({ ok: true, frames: 1, images: 1 })
    expect(got).toHaveLength(1)
    const p = got[0]!
    expect(p.name).toBe("Test")
    expect(p.media.map((m) => m.path).sort()).toEqual(["media/abc123.png", "renders/1-2.png"])
    expect(Buffer.from(p.media[0]!.bytes).subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const slim = JSON.parse(p.json)
    expect(slim.gora.images.abc123).toEqual({ mimeType: "image/png", size: 7, file: "media/abc123.png" })
    expect(p.json).not.toContain(PNG_B64)
    expect(closed).toEqual(["received"])
    expect(r.running).toBe(false)
    await expect(call(port, { headers: { ...json, "x-gora-code": plain(code) }, body: goodFile() })).rejects.toThrow()
  })

  it("accepts the code in any case and with the dash", async () => {
    const { r, got } = make()
    const { port, code } = await r.start()
    const res = await call(port, { headers: { ...json, "x-gora-code": code.toLowerCase() }, body: goodFile() })
    expect(res.status).toBe(200)
    expect(got).toHaveLength(1)
  })

  it("refuses a wrong code, and closes after five", async () => {
    const { r, got, closed } = make({ maxWrongCodes: 3 })
    const { port } = await r.start()
    for (let i = 0; i < 2; i++) expect((await call(port, { headers: { ...json, "x-gora-code": "AAAAAAAA" }, body: goodFile() })).status).toBe(401)
    expect(r.running).toBe(true)
    await call(port, { headers: { ...json, "x-gora-code": "AAAAAAAA" }, body: goodFile() })
    expect(r.running).toBe(false)
    expect(closed).toEqual(["too_many_attempts"])
    expect(got).toHaveLength(0)
  })

  it("refuses a web origin, a rebinding Host and a missing code, without spending an attempt", async () => {
    const { r, got } = make()
    const { port, code } = await r.start()
    const good = { ...json, "x-gora-code": plain(code) }
    expect((await call(port, { headers: { ...good, origin: "https://evil.example" }, body: goodFile() })).status).toBe(403)
    expect((await call(port, { headers: good, host: `evil.example:${port}`, body: goodFile() })).status).toBe(403)
    expect((await call(port, { headers: json, body: goodFile() })).status).toBe(401)
    expect(got).toHaveLength(0)
    expect((await call(port, { headers: good, body: goodFile() })).status).toBe(200)
  })

  it("rejects an oversized body (413) and a non-export (400) and stays open for a fixed retry", async () => {
    const { r, got } = make({ maxBytes: 2000 })
    const { port, code } = await r.start()
    const good = { ...json, "x-gora-code": plain(code) }
    expect((await call(port, { headers: good, body: "x".repeat(5000) })).status).toBe(413)
    expect((await call(port, { headers: good, body: JSON.stringify({ hello: 1 }) })).status).toBe(400)
    expect((await call(port, { headers: good, body: "not json" })).status).toBe(400)
    expect(r.running).toBe(true)
    expect((await call(port, { headers: good, body: JSON.stringify({ document: { type: "DOCUMENT", children: [] } }) })).status).toBe(200)
    expect(got).toHaveLength(1)
  })

  it("expires by itself", async () => {
    const { r, closed } = make({ ttlMs: 30 })
    await r.start()
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(closed).toEqual(["expired"])
  })

  it("falls to the next port when one is taken and fails plainly when all are", async () => {
    const a = createFigmaReceiver({ ports: [0], onReceived: () => undefined })
    const { port } = await a.start()
    const b = createFigmaReceiver({ ports: [port, 0], onReceived: () => undefined })
    const started = await b.start()
    expect(started.port).not.toBe(port)
    const c = createFigmaReceiver({ ports: [port], onReceived: () => undefined })
    await expect(c.start()).rejects.toThrow(/are busy/)
    a.stop(); b.stop()
  })

  it("splitExport refuses a path-like image key", () => {
    const text = JSON.stringify({ document: { type: "DOCUMENT", children: [] }, gora: { images: { "../../x": { base64: "AAAA", mimeType: "image/png" } } } })
    expect(splitExport(text).media[0]!.path).toBe("media/-x.png")
  })

  it("splitExport drops a file or path the sender put on an image entry, with or without bytes", () => {
    const text = JSON.stringify({ document: { type: "DOCUMENT", children: [] }, gora: { images: { a: { file: "../../x", path: "/etc/passwd", mimeType: "image/png" }, b: { base64: "AAAA", file: "../../y", mimeType: "image/png" } } } })
    const out = JSON.parse(splitExport(text).json)
    expect(out.gora.images.a).toEqual({ mimeType: "image/png" })
    expect(out.gora.images.b.file).toBe("media/b.png")
  })

  it("a ping with the code says whether it fits; a wrong one counts as an attempt", async () => {
    const { r, closed } = make({ maxWrongCodes: 2 })
    const { port, code } = await r.start()
    const ok = await call(port, { method: "GET", path: "/gora-figma/v1/ping", headers: { origin: "null", "x-gora-code": plain(code).toLowerCase() } })
    expect(JSON.parse(ok.body)).toEqual({ app: "gora", ready: true, codeOk: true })
    const bad = await call(port, { method: "GET", path: "/gora-figma/v1/ping", headers: { "x-gora-code": "AAAAAAAA" } })
    expect(JSON.parse(bad.body).codeOk).toBe(false)
    await call(port, { method: "GET", path: "/gora-figma/v1/ping", headers: { "x-gora-code": "BBBBBBBB" } })
    expect(r.running).toBe(false)
    expect(closed).toEqual(["too_many_attempts"])
  })

  it("the upload's answer still arrives although the door closes with it", async () => {
    const { r, got } = make()
    const { port, code } = await r.start()
    const res = await call(port, { headers: { ...json, "x-gora-code": plain(code) }, body: goodFile() })
    expect(res.status).toBe(200)
    expect(JSON.parse(res.body)).toMatchObject({ ok: true, frames: 1 })
    expect(got).toHaveLength(1)
  })
})
