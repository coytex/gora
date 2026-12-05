/** The WhatsApp webhook door over real HTTP: handshake, signed POST, size cap, wrong path and method. */
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createWhatsAppWebhookHandler } from "../whatsapp-http"

describe("whatsapp webhook http", () => {
  let server: Server
  let base: string
  const seen: Array<{ raw: string; signature: string | undefined }> = []
  beforeEach(async () => {
    seen.length = 0
    const service = { webhookVerify: (query: URLSearchParams) => (query.get("hub.verify_token") === "tok-123456" ? { status: 200, body: query.get("hub.challenge") ?? "" } : { status: 403, body: "" }), webhookReceive: (raw: Buffer, signature: string | undefined) => { seen.push({ raw: raw.toString(), signature }); return signature === "sha256=ok" ? 200 : 401 } }
    const handler = createWhatsAppWebhookHandler(() => service as never)
    server = createServer((req, res) => { void handler(req, res, new URL(req.url ?? "", "http://x").pathname) })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())))

  it("answers the handshake with the plain challenge", async () => {
    const ok = await fetch(`${base}/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=tok-123456&hub.challenge=777`)
    expect([ok.status, await ok.text()]).toEqual([200, "777"])
    expect((await fetch(`${base}/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=bad&hub.challenge=777`)).status).toBe(403)
  })
  it("hands the raw body and the signature header to the service", async () => {
    const res = await fetch(`${base}/whatsapp/webhook`, { method: "POST", headers: { "x-hub-signature-256": "sha256=ok" }, body: '{"a": 1}' })
    expect(res.status).toBe(200)
    expect(seen).toEqual([{ raw: '{"a": 1}', signature: "sha256=ok" }])
    expect((await fetch(`${base}/whatsapp/webhook`, { method: "POST", body: "{}" })).status).toBe(401)
  })
  it("refuses an oversized body, other paths and other methods", async () => {
    expect((await fetch(`${base}/whatsapp/webhook`, { method: "POST", headers: { "x-hub-signature-256": "sha256=ok" }, body: "x".repeat(1024 * 1024 + 10) }).catch(() => ({ status: 413 }))).status).toBe(413)
    expect((await fetch(`${base}/whatsapp/other`)).status).toBe(404)
    expect((await fetch(`${base}/whatsapp/webhook`, { method: "PUT", body: "{}" })).status).toBe(405)
  })
})
