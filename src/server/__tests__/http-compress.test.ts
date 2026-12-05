/**
 * Compression + ETag of the tRPC HTTP replies (src/server/http-compress.ts). Raw sockets, so the wire bytes are what is measured.
 * better-sqlite3 is built for Electron's ABI: run with `npm test`.
 */
import Database from "better-sqlite3"
import { createServer, request, type IncomingHttpHeaders } from "node:http"
import type { AddressInfo } from "node:net"
import { brotliDecompressSync, gunzipSync } from "node:zlib"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { initTRPC } from "@trpc/server"
import superjson from "superjson"
import { z } from "zod"
import { DeviceRegistry } from "../auth"
import { createServerHttp, type ServerHttp } from "../http"
import { COMPRESS_BUFFER_CAP_BYTES, pickEncoding, withHttpCompression } from "../http-compress"

const t = initTRPC.create({ transformer: superjson })
const big = { rows: Array.from({ length: 3000 }, (_, i) => ({ id: `task-${i}`, title: `Задача номер ${i}`, brief: { goal: "цель ".repeat(40) }, status: "done" })) }
let counter = 0
const appRouter = t.router({
  big: t.procedure.query(() => big),
  huge: t.procedure.query(() => ({ text: "я".repeat(5 * 1024 * 1024) })),
  small: t.procedure.query(() => ({ ok: true })),
  changing: t.procedure.query(() => ({ n: ++counter, pad: "p".repeat(2000) })),
  echo: t.procedure.input(z.object({ text: z.string() })).mutation(({ input }) => ({ text: input.text.repeat(500) })),
})

describe("pickEncoding", () => {
  it("prefers br, then gzip, honours q=0 and identity", () => {
    expect(pickEncoding("gzip")).toBe("gzip")
    expect(pickEncoding("gzip, deflate, br")).toBe("br")
    expect(pickEncoding("br;q=0, gzip")).toBe("gzip")
    expect(pickEncoding("identity")).toBeNull()
    expect(pickEncoding("*")).toBe("br")
    expect(pickEncoding(undefined)).toBeNull()
    expect(pickEncoding("deflate")).toBeNull()
  })
})

describe("tRPC HTTP compression and ETag", () => {
  let http: ServerHttp
  let db: Database.Database
  let port: number
  let token: string

  beforeAll(async () => {
    const { migrateDatabase, REPO_MIGRATIONS_DIR } = await import("../../main/lib/db/migrate")
    db = new Database(":memory:")
    migrateDatabase(db, REPO_MIGRATIONS_DIR)
    const registry = new DeviceRegistry({ sqlite: db })
    token = registry.create({ label: "Pixel", platform: "android" }).token
    http = createServerHttp({ router: appRouter as never, registry, health: () => ({}) as never, bootstrap: async () => {}, log: () => {} })
    await new Promise<void>((resolve) => http.server.listen(0, "127.0.0.1", resolve))
    port = (http.server.address() as AddressInfo).port
  })
  afterAll(async () => {
    await http.close()
    db.close()
  })

  function call(path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
    return new Promise<{ status: number; headers: IncomingHttpHeaders; raw: Buffer }>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path, method: options.method ?? "GET", headers: { authorization: `Bearer ${token}`, ...options.headers } }, (res) => {
        const parts: Buffer[] = []
        res.on("data", (chunk: Buffer) => parts.push(chunk))
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, raw: Buffer.concat(parts) }))
      })
      req.on("error", reject)
      if (options.body) req.write(options.body)
      req.end()
    })
  }

  it("without Accept-Encoding the body is identity and carries an ETag", async () => {
    const plain = await call("/trpc/big")
    expect(plain.status).toBe(200)
    expect(plain.headers["content-encoding"]).toBeUndefined()
    expect(plain.headers.etag).toMatch(/^W\//)
    expect(Number(plain.headers["content-length"])).toBe(plain.raw.length)
    expect(JSON.parse(plain.raw.toString("utf8")).result.data.json.rows).toHaveLength(3000)
    expect(plain.raw.length).toBeGreaterThan(1_000_000)
  })

  it("gzip and br shrink a large reply and decode to the same JSON; the reduction is measured", async () => {
    const plain = await call("/trpc/big")
    const gz = await call("/trpc/big", { headers: { "accept-encoding": "gzip" } })
    expect(gz.headers["content-encoding"]).toBe("gzip")
    expect(gz.headers.vary).toMatch(/Accept-Encoding/i)
    expect(Number(gz.headers["content-length"])).toBe(gz.raw.length)
    expect(gunzipSync(gz.raw).equals(plain.raw)).toBe(true)
    const br = await call("/trpc/big", { headers: { "accept-encoding": "gzip, br" } })
    expect(br.headers["content-encoding"]).toBe("br")
    expect(brotliDecompressSync(br.raw).equals(plain.raw)).toBe(true)
    expect(gz.raw.length).toBeLessThan(plain.raw.length / 8)
    expect(gz.headers.etag).toBe(plain.headers.etag)
    console.log(`[compress] identity ${plain.raw.length} B, gzip ${gz.raw.length} B, br ${br.raw.length} B`)
  })

  it("small replies stay identity; a mutation (POST) is compressed but gets no ETag", async () => {
    const small = await call("/trpc/small", { headers: { "accept-encoding": "gzip" } })
    expect(small.headers["content-encoding"]).toBeUndefined()
    const post = await call("/trpc/echo", { method: "POST", headers: { "accept-encoding": "gzip", "content-type": "application/json" }, body: JSON.stringify({ json: { text: "abcdefghij" } }) })
    expect(post.status).toBe(200)
    expect(post.headers["content-encoding"]).toBe("gzip")
    expect(post.headers.etag).toBeUndefined()
    expect(JSON.parse(gunzipSync(post.raw).toString("utf8")).result.data.json.text).toHaveLength(5000)
  })

  it("If-None-Match answers 304 with no body (also with gzip), and a changed reply is sent again", async () => {
    const first = await call("/trpc/big", { headers: { "accept-encoding": "gzip" } })
    const again = await call("/trpc/big", { headers: { "accept-encoding": "gzip", "if-none-match": first.headers.etag as string } })
    expect(again.status).toBe(304)
    expect(again.raw.length).toBe(0)
    expect(again.headers.etag).toBe(first.headers.etag)
    const one = await call("/trpc/changing")
    const two = await call("/trpc/changing", { headers: { "if-none-match": one.headers.etag as string } })
    expect(two.status).toBe(200)
    expect(two.headers.etag).not.toBe(one.headers.etag)
  })

  it("errors are not tagged and unauthorised calls still answer 401", async () => {
    const bad = await call("/trpc/nope", { headers: { "accept-encoding": "gzip" } })
    expect(bad.status).toBe(404)
    expect(bad.headers.etag).toBeUndefined()
    const anon = await new Promise<number>((resolve) => {
      const req = request({ host: "127.0.0.1", port, path: "/trpc/big", headers: { "accept-encoding": "gzip" } }, (res) => { res.resume(); resolve(res.statusCode ?? 0) })
      req.end()
    })
    expect(anon).toBe(401)
  })

  it("tRPC server: a 10 MB reply streams uncompressed with no ETag, a 1.4 MB one still compresses", async () => {
    const huge = await call("/trpc/huge", { headers: { "accept-encoding": "gzip" } })
    expect(huge.status).toBe(200)
    expect(huge.raw.length).toBeGreaterThan(COMPRESS_BUFFER_CAP_BYTES)
    expect(huge.headers["content-encoding"]).toBeUndefined()
    expect(huge.headers.etag).toBeUndefined()
    expect(JSON.parse(huge.raw.toString("utf8")).result.data.json.text.length).toBe(5 * 1024 * 1024)
    const bigger = await call("/trpc/big", { headers: { "accept-encoding": "gzip" } })
    expect(bigger.headers["content-encoding"]).toBe("gzip")
    expect(bigger.headers.etag).toBeDefined()
  })
})

describe("the buffer cap (a huge reply is streamed, never held, hashed or brotli-ed)", () => {
  const cap = COMPRESS_BUFFER_CAP_BYTES
  async function serve(handler: (res: import("node:http").ServerResponse) => void) {
    const server = createServer((req, res) => { withHttpCompression(req, res); res.setHeader("Content-Type", "application/json"); handler(res) })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    const port = (server.address() as AddressInfo).port
    const get = (headers: Record<string, string>) => new Promise<{ status: number; headers: IncomingHttpHeaders; raw: Buffer }>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: "/", headers }, (res) => {
        const parts: Buffer[] = []
        res.on("data", (c: Buffer) => parts.push(c))
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, raw: Buffer.concat(parts) }))
      })
      req.on("error", reject)
      req.end()
    })
    return { get, close: () => new Promise<void>((resolve) => server.close(() => resolve())) }
  }
  const chunk = (n: number, ch = "a") => Buffer.from(ch.repeat(n))

  it("one write above the cap passes through unchanged: no encoding, no ETag, bytes intact", async () => {
    const body = Buffer.from(JSON.stringify({ text: "x".repeat(cap + 1024) }))
    const s = await serve((res) => { res.end(body) })
    const r = await s.get({ "accept-encoding": "gzip, br" })
    await s.close()
    expect(r.status).toBe(200)
    expect(r.headers["content-encoding"]).toBeUndefined()
    expect(r.headers.etag).toBeUndefined()
    expect(r.raw.equals(body)).toBe(true)
  })

  it("many writes that cross the cap stream the rest through (headers consistent, all bytes arrive once)", async () => {
    const pieces = Array.from({ length: 12 }, (_, i) => chunk(1024 * 1024, String.fromCharCode(97 + i)))
    const s = await serve((res) => { for (const p of pieces) res.write(p); res.end() })
    const r = await s.get({ "accept-encoding": "gzip" })
    await s.close()
    expect(r.headers["content-encoding"]).toBeUndefined()
    expect(r.headers.etag).toBeUndefined()
    expect(r.headers["content-length"]).toBeUndefined()
    expect(r.raw.equals(Buffer.concat(pieces))).toBe(true)
  })

  it("a conditional request for a reply above the cap gets the body, never a 304", async () => {
    const s = await serve((res) => { res.write(chunk(cap)); res.end(chunk(10)) })
    const r = await s.get({ "accept-encoding": "gzip", "if-none-match": 'W/"anything"' })
    await s.close()
    expect(r.status).toBe(200)
    expect(r.raw.length).toBe(cap + 10)
  })

  it("exactly at the cap is still buffered: compressed and tagged", async () => {
    const body = Buffer.from(JSON.stringify({ t: "z".repeat(1024) }).padEnd(cap, " "))
    const s = await serve((res) => { res.end(body) })
    const r = await s.get({ "accept-encoding": "gzip" })
    await s.close()
    expect(r.headers["content-encoding"]).toBe("gzip")
    expect(r.headers.etag).toMatch(/^W\//)
    expect(gunzipSync(r.raw).equals(body)).toBe(true)
  })

  it("a multi-write reply below the cap is compressed, tagged and 304-able", async () => {
    const pieces = [chunk(3000, "a"), chunk(3000, "b"), chunk(3000, "c")]
    const s = await serve((res) => { for (const p of pieces) res.write(p); res.end() })
    const first = await s.get({ "accept-encoding": "gzip" })
    expect(first.headers["content-encoding"]).toBe("gzip")
    expect(gunzipSync(first.raw).equals(Buffer.concat(pieces))).toBe(true)
    const again = await s.get({ "accept-encoding": "gzip", "if-none-match": first.headers.etag as string })
    await s.close()
    expect(again.status).toBe(304)
  })

})
