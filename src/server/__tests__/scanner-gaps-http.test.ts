import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, describe, expect, it } from "vitest"
import { listScannerGaps } from "../../main/lib/structure/scanner-gaps"
import { createReceiver, RateLimiter } from "../../main/lib/structure/scanner-gaps-receiver"
import { memoryKv } from "../../main/lib/structure/__tests__/memory-kv"
import { createScannerGapsHandler } from "../scanner-gaps-http"

const INSTALL = "7c0a1f1e-3b53-4d5c-9a43-0c4f2f6f0a11"
const pattern = { id: "0123456789abcdef", kind: "endpoint", language: "python", stacks: ["flask"], signature: '@<var>.route("…")', count: 2, projects: 1 }
const payload = (over: Record<string, unknown> = {}) => ({ installId: INSTALL, appVersion: "1.0.0", patterns: [pattern], ...over })

let server: Server | null = null
afterEach(() => { server?.close(); server = null })

async function start(env: NodeJS.ProcessEnv, kv = memoryKv(), receiver = createReceiver({ sqlite: kv })) {
  const handler = createScannerGapsHandler({ env, sqlite: kv, receiver })
  server = createServer((req, res) => { void handler(req, res, new URL(req.url ?? "/", "http://x").pathname) })
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const post = (path: string, body: unknown, headers: Record<string, string> = { "Content-Type": "application/json" }) =>
    fetch(base + path, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) })
  return { base, post, kv }
}
const ON = { GORA_ACCEPT_SCANNER_GAPS: "1" }

describe("receiver route", () => {
  it("does not exist unless GORA_ACCEPT_SCANNER_GAPS=1", async () => {
    for (const env of [{}, { GORA_ACCEPT_SCANNER_GAPS: "0" }, { GORA_ACCEPT_SCANNER_GAPS: "true" }]) {
      const { post, kv } = await start(env)
      expect((await post("/v1/scanner-gaps", payload())).status).toBe(404)
      expect(listScannerGaps({}, kv).gaps).toHaveLength(0)
      server!.close()
    }
  })

  it("accepts a valid report, merges it per install and shows the installs count", async () => {
    const { post, kv } = await start(ON)
    const res = await post("/v1/scanner-gaps", payload())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, accepted: 1 })
    // the same install re-sends a changed count: replaced, not added
    await post("/v1/scanner-gaps", payload({ patterns: [{ ...pattern, count: 5 }] }))
    await post("/v1/scanner-gaps", payload({ installId: "11111111-1111-4111-8111-111111111111", patterns: [{ ...pattern, count: 1 }] }))
    const g = listScannerGaps({}, kv).gaps[0]!
    expect(g).toMatchObject({ kind: "endpoint", language: "python", stacks: ["flask"], status: "open", installs: 2, count: 6 })
  })

  it("stores an example marked as coming from another install, with the base name only", async () => {
    const { post, kv } = await start(ON)
    const { id: _id, count: _c, projects: _p, ...rest } = pattern
    const res = await post("/v1/scanner-gaps/example", { installId: INSTALL, appVersion: "1", id: pattern.id, ...rest, example: { snippet: '@app.route("/x") password=hunter2', file: "views.py" } })
    expect(res.status).toBe(200)
    const ex = listScannerGaps({}, kv).gaps[0]!.examples[0]!
    expect(ex.projectId).toBe("install:7c0a1f1e")
    expect(ex.file).toBe("views.py")
    expect(ex.snippet).not.toContain("hunter2")
    const bad = await post("/v1/scanner-gaps/example", { installId: INSTALL, appVersion: "1", id: pattern.id, ...rest, example: { snippet: "x", file: "a/b/views.py" } })
    expect(bad.status).toBe(400)
  })

  it("validates strictly", async () => {
    const { post, kv } = await start(ON)
    const bads: unknown[] = [
      payload({ installId: "not-a-uuid" }),
      payload({ patterns: [] }),
      payload({ extra: 1 }),
      payload({ patterns: [{ ...pattern, snippet: "leak" }] }),
      payload({ patterns: [{ ...pattern, kind: "weird" }] }),
      payload({ patterns: [{ ...pattern, count: -1 }] }),
      payload({ patterns: [{ ...pattern, id: "xyz" }] }),
      payload({ patterns: Array.from({ length: 201 }, () => pattern) }),
      [],
    ]
    for (const b of bads) expect((await post("/v1/scanner-gaps", b)).status, JSON.stringify(b).slice(0, 80)).toBe(400)
    expect((await post("/v1/scanner-gaps", "{not json")).status).toBe(400)
    expect((await post("/v1/scanner-gaps", "x", { "Content-Type": "text/plain" })).status).toBe(415)
    expect((await fetch(`${(server!.address() as AddressInfo).port ? "http://127.0.0.1:" + (server!.address() as AddressInfo).port : ""}/v1/scanner-gaps`)).status).toBe(405)
    expect(listScannerGaps({}, kv).gaps).toHaveLength(0)
  })

  it("refuses bodies above 64 KB", async () => {
    const { post } = await start(ON)
    const big = payload({ appVersion: "x".repeat(70_000) })
    const res = await post("/v1/scanner-gaps", big).catch(() => null)
    // either a clean 413 or the connection closed by the server
    if (res) expect(res.status).toBe(413)
  })

  it("rate limits per install and per IP", async () => {
    const kv = memoryKv()
    const { post } = await start(ON, kv, createReceiver({ sqlite: kv, perInstall: 2, perIp: 100 }))
    expect((await post("/v1/scanner-gaps", payload())).status).toBe(200)
    expect((await post("/v1/scanner-gaps", payload())).status).toBe(200)
    const limited = await post("/v1/scanner-gaps", payload())
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0)
    // another install is not affected
    expect((await post("/v1/scanner-gaps", payload({ installId: "22222222-2222-4222-8222-222222222222" }))).status).toBe(200)
    server!.close()
    const kv2 = memoryKv()
    const ip = await start(ON, kv2, createReceiver({ sqlite: kv2, perInstall: 100, perIp: 2 }))
    const ids = ["33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444", "55555555-5555-4555-8555-555555555555"]
    const statuses: number[] = []
    for (const installId of ids) statuses.push((await ip.post("/v1/scanner-gaps", payload({ installId }))).status)
    expect(statuses).toEqual([200, 200, 429])
  })
})

describe("RateLimiter", () => {
  it("opens a new window after it ends and bounds its memory", () => {
    const l = new RateLimiter(1, 1000, 3)
    expect(l.take("a", 0)).toBe(true)
    expect(l.take("a", 10)).toBe(false)
    expect(l.take("a", 1000)).toBe(true)
    for (const k of ["b", "c", "d", "e"]) l.take(k, 1001)
    expect(l.take("e", 1002)).toBe(false)
  })
})
