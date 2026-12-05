import { afterEach, describe, expect, it } from "vitest"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { engineSlotCap, engineSlotKey, setLocalApiBaseUrlResolver, slotKind } from "../concurrency"
import { isPrivateNetworkUrl } from "../../../../shared/private-network"
import { resetChildSlotsForTests, tryAcquireChildSlot } from "../../subagents/child-slots"
import { localFetch } from "../../openai-compatible/local-fetch"
import { connectionLost } from "../../openai-compatible/runtime"
import { probeBaseUrl, probeProviderHealth, resetProviderHealthCacheForTests } from "../../subagents/health"

const QWEN = "openai:e75c94c2-58a2-4acc-b0ea-8f190a1aa41c"
const URLS: Record<string, string> = { [QWEN]: "http://172.21.0.1:20999/v1", "openai:hosted": "https://api.example.com/v1" }
const resolveLocal = (provider: string) => { const url = URLS[provider]; return url && isPrivateNetworkUrl(url) ? url : null }

afterEach(() => { setLocalApiBaseUrlResolver(null); resetChildSlotsForTests(); resetProviderHealthCacheForTests() })

describe("a local openai:<id> provider shares its server's one slot", () => {
  it("is local, capped at one, and keyed like its acp alias", () => {
    setLocalApiBaseUrlResolver(resolveLocal)
    expect(slotKind(QWEN)).toBe("local")
    expect(slotKind("openai:hosted")).toBe("other")
    expect(engineSlotCap(QWEN, 8, null)).toMatchObject({ kind: "local", cap: 1 })
    expect(engineSlotKey(QWEN, resolveLocal)).toBe("local:172.21.0.1:20999")
    expect(engineSlotKey("acp:local-qwen", () => URLS[QWEN]!)).toBe(engineSlotKey(QWEN, resolveLocal))
  })

  it("four helpers asked at once: one starts, three queue until it releases", () => {
    setLocalApiBaseUrlResolver(resolveLocal)
    const key = engineSlotKey(QWEN, resolveLocal)
    const cap = engineSlotCap(QWEN, 8, null).cap
    const first = tryAcquireChildSlot(key, cap, 64)
    expect(first).toBeTypeOf("function")
    expect([1, 2, 3].map(() => tryAcquireChildSlot(key, cap, 64))).toEqual([null, null, null])
    first!()
    expect(tryAcquireChildSlot(key, cap, 64)).toBeTypeOf("function")
  })

  it("without the resolver an openai provider is an uncapped «other» engine (hosted)", () => {
    expect(slotKind(QWEN)).toBe("other")
    expect(engineSlotCap(QWEN, 8, null).cap).toBe(8)
  })

  it("tells private addresses from hosted ones", () => {
    for (const url of ["http://127.0.0.1:8080/v1", "http://172.21.0.1:20999/v1", "http://10.1.2.3/v1", "http://192.168.1.5:1234", "http://localhost:11434/v1", "http://[::1]:8080"]) expect(isPrivateNetworkUrl(url)).toBe(true)
    for (const url of ["https://api.openai.com/v1", "http://172.32.0.1/v1", "http://8.8.8.8", "not a url"]) expect(isPrivateNetworkUrl(url)).toBe(false)
  })
})

describe("a dropped model connection is explained, not «other side closed»", () => {
  it("recognises the Node and undici failure shapes", () => {
    expect(connectionLost(new Error("Cannot connect to API: other side closed"))).toBe(true)
    expect(connectionLost(new TypeError("terminated"))).toBe(true)
    expect(connectionLost(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }))).toBe(true)
    expect(connectionLost(Object.assign(new Error("x"), { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } }))).toBe(true)
    expect(connectionLost(new Error("model not found"))).toBe(false)
  })
})

async function withServer(handler: http.RequestListener, run: (base: string) => Promise<void>) {
  const server = http.createServer(handler)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  try { await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`) } finally { server.closeAllConnections(); server.close() }
}

describe("localFetch", () => {
  it("posts a body and streams the answer back as a web Response", async () => {
    await withServer((req, res) => {
      let body = ""
      req.on("data", chunk => { body += chunk }).on("end", () => {
        res.writeHead(200, { "content-type": "text/event-stream" })
        res.write(`data: ${body}\n\n`)
        setTimeout(() => res.end("data: [DONE]\n\n"), 20)
      })
    }, async base => {
      const response = await localFetch(`${base}/chat/completions`, { method: "POST", body: "ping", headers: { "content-type": "text/plain" }, redirect: "error" })
      expect(response.status).toBe(200)
      expect(await response.text()).toBe("data: ping\n\ndata: [DONE]\n\n")
    })
  })

  it("Stop (the AbortSignal) ends a request the model never answers", async () => {
    await withServer(() => { /* never answers */ }, async base => {
      const controller = new AbortController()
      const pending = localFetch(`${base}/x`, { method: "POST", body: "{}", signal: controller.signal })
      setTimeout(() => controller.abort(), 30)
      await expect(pending).rejects.toBeTruthy()
    })
  })
})

describe("the health probe", () => {
  it("is null for a provider it cannot place (hosted, or not a local connection)", async () => {
    expect(await probeProviderHealth("claude-code")).toBeNull()
  })

  it("is null for a server that answers (any HTTP status), a reason for a port nobody listens on", async () => {
    await withServer((_req, res) => { res.writeHead(401).end() }, async base => {
      expect(await probeBaseUrl({ baseUrl: base })).toBeNull()
    })
    const closed = http.createServer()
    await new Promise<void>(resolve => closed.listen(0, "127.0.0.1", resolve))
    const dead = `http://127.0.0.1:${(closed.address() as AddressInfo).port}/v1`
    await new Promise(resolve => closed.close(resolve))
    expect(await probeBaseUrl({ baseUrl: dead })).toMatch(/did not answer.*ECONNREFUSED/)
  })
})
