import { readFile } from "node:fs/promises"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { Readable } from "node:stream"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createEngineFetch, engineJson, OriginRegistry } from "../engine-fetch"
import { tempProfile } from "./fakes"

let server: http.Server
let base: string
let handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
let profile: Awaited<ReturnType<typeof tempProfile>>
const origins = new OriginRegistry()
const fetch = createEngineFetch(origins)

beforeEach(async () => {
  profile = await tempProfile()
  handler = (_req, res) => { res.end("ok") }
  server = http.createServer((req, res) => handler(req, res))
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(async () => {
  await new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) })
  await profile.cleanup()
})

describe("engine-fetch", () => {
  it("refuses an origin no engine registered", async () => {
    await expect(fetch({ url: `${base}/x` })).rejects.toMatchObject({ code: "engine-unavailable" })
    origins.add(base)
    const reply = await fetch({ url: `${base}/x` })
    expect(reply.body?.toString()).toBe("ok")
    origins.remove(base)
    await expect(fetch({ url: `${base}/x` })).rejects.toMatchObject({ code: "engine-unavailable" })
  })

  it("never follows a redirect", async () => {
    origins.add(base)
    let hits = 0
    handler = (req, res) => { hits += 1; if (req.url === "/a") { res.writeHead(302, { location: "/b" }); res.end() } else res.end("b") }
    await expect(fetch({ url: `${base}/a`, headers: { Authorization: "Bearer k" } })).rejects.toMatchObject({ code: "provider-error" })
    expect(hits).toBe(1)
  })

  it("sends the bearer key and parses JSON; an error status becomes a failure with the key redacted", async () => {
    origins.add(base)
    handler = (req, res) => {
      if (req.url === "/bad") { res.writeHead(403, { "content-type": "application/json" }); res.end(JSON.stringify({ detail: "Forbidden sk-secret-key-123" })); return }
      res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ auth: req.headers.authorization }))
    }
    expect((await engineJson(fetch, { url: `${base}/ok`, apiKey: "sk-secret-key-123" })).json).toEqual({ auth: "Bearer sk-secret-key-123" })
    const error = await engineJson(fetch, { url: `${base}/bad`, apiKey: "sk-secret-key-123" }).catch((e) => e)
    expect(error.code).toBe("unauthorized")
    expect(error.message).not.toContain("sk-secret-key-123")
  })

  it("times out when the headers never come, and honours an abort", async () => {
    origins.add(base)
    handler = () => { /* never answers */ }
    await expect(fetch({ url: `${base}/slow`, headersTimeoutMs: 60 })).rejects.toMatchObject({ code: "timeout" })
    const abort = new AbortController()
    const pending = fetch({ url: `${base}/slow`, headersTimeoutMs: 5000, signal: abort.signal })
    setTimeout(() => abort.abort(new Error("stop")), 30)
    await expect(pending).rejects.toThrow("stop")
  })

  it("caps the answer, and spills a large one to a staged file", async () => {
    origins.add(base)
    const big = Buffer.alloc(300_000, 7)
    handler = (_req, res) => { res.end(big) }
    await expect(fetch({ url: `${base}/big`, maxBytes: 1000 })).rejects.toMatchObject({ code: "too-large" })
    const spilled = await fetch({ url: `${base}/big`, spill: { dir: `${profile.dir}/stage`, thresholdBytes: 1000 } })
    expect(spilled.body).toBeNull()
    expect((await readFile(spilled.file!)).equals(big)).toBe(true)
    const small = await fetch({ url: `${base}/big`, spill: { dir: `${profile.dir}/stage`, thresholdBytes: 10_000_000 } })
    expect(small.file).toBeNull()
    expect(small.body!.length).toBe(big.length)
  })

  it("streams a request body with its length", async () => {
    origins.add(base)
    handler = (req, res) => { const chunks: Buffer[] = []; req.on("data", (c) => chunks.push(c)); req.on("end", () => res.end(`${req.headers["content-length"]}:${Buffer.concat(chunks).toString()}`)) }
    const reply = await fetch({ url: `${base}/up`, method: "POST", body: Readable.from([Buffer.from("ab"), Buffer.from("cde")]), contentLength: 5 })
    expect(reply.body?.toString()).toBe("5:abcde")
  })
})
