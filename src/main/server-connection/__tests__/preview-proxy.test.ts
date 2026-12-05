/**
 * The desktop's local preview proxy (../preview-proxy.ts): forwarding to the
 * server's `/preview/<port>/` with the token added here, WebSocket upgrades,
 * the path and Host guards, and the lifecycle (start on demand, stop when the
 * tab releases it or after idle, restart on the same local port).
 */
import { createServer, request, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import WebSocket, { WebSocketServer } from "ws"
import { PREVIEW_MODE_HEADER } from "../../../shared/preview-proxy"
import { PreviewProxyManager, previewUpstreamPath, type PreviewProxyOptions } from "../preview-proxy"

/** Stands in for the Gora server: records what reached it, echoes, and upgrades /preview/<port>/ws. */
async function fakeServer() {
  const requests: IncomingMessage[] = []
  const server: Server = createServer((req, res) => {
    requests.push(req)
    let body = ""
    req.on("data", (chunk) => (body += chunk))
    req.on("end", () => {
      if (req.url?.endsWith("/redirect")) {
        res.writeHead(302, { Location: "/login" })
        return res.end()
      }
      res.writeHead(200, { "content-type": "application/json", "set-cookie": ["a=1; Path=/"] })
      res.end(JSON.stringify({ url: req.url, method: req.method, body, authorization: req.headers.authorization, site: req.headers["x-gora-preview-authorization"], mode: req.headers[PREVIEW_MODE_HEADER], host: req.headers.host }))
    })
  })
  const wss = new WebSocketServer({ noServer: true })
  server.on("upgrade", (req, socket, head) => {
    requests.push(req)
    if (req.headers.authorization !== "Bearer gdt_test") {
      socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n")
      return
    }
    if (!req.url?.startsWith("/preview/3000/")) {
      socket.end("HTTP/1.1 403 Gora Preview Port Refused\r\nContent-Length: 0\r\n\r\n")
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => ws.on("message", (data) => ws.send(`echo:${data}`)))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as AddressInfo).port
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of wss.clients) client.terminate()
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

describe("previewUpstreamPath", () => {
  it("keeps every request under /preview/<port>/", () => {
    expect(previewUpstreamPath(3000, "/")).toBe("/preview/3000/")
    expect(previewUpstreamPath(3000, "/_next/static/a.js?v=1")).toBe("/preview/3000/_next/static/a.js?v=1")
    expect(previewUpstreamPath(3000, "/../../trpc/runtime.whoami")).toBe("/preview/3000/trpc/runtime.whoami")
    expect(previewUpstreamPath(3000, "/%2e%2e/%2e%2e/trpc/x")).toBe("/preview/3000/trpc/x")
    expect(previewUpstreamPath(3000, "/a/..\\..\\..\\trpc")).toBe("/preview/3000/trpc")
    expect(previewUpstreamPath(3000, "http://evil.example/trpc")).toBeNull()
    expect(previewUpstreamPath(3000, "//evil.example/trpc")).toBeNull()
  })
})

describe("PreviewProxyManager", () => {
  let server: Awaited<ReturnType<typeof fakeServer>>
  let clock = 0
  let manager: PreviewProxyManager
  const make = (options: Partial<PreviewProxyOptions> = {}) =>
    new PreviewProxyManager({
      upstream: () => ({ baseUrl: server.baseUrl, headers: { authorization: "Bearer gdt_test", "x-gora-protocol-version": "1" } }),
      now: () => clock,
      releaseGraceMs: 0,
      preferredLocalPort: () => 0,
      log: () => {},
      ...options,
    })

  beforeEach(async () => {
    clock = 1_000
    server = await fakeServer()
  })
  afterEach(async () => {
    await manager?.closeAll()
    await server.close()
  })

  it("starts on demand, forwards with the token and root mode, and reuses the listener", async () => {
    manager = make()
    expect(manager.active()).toEqual([])
    const first = await manager.open(3000, "lease-a")
    expect(first.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
    expect(manager.active()).toEqual([3000])
    const response = await fetch(`${first.url}api/x?q=1`, { method: "POST", body: "hi", headers: { authorization: "Basic app", "x-gora-protocol-version": "9" } })
    expect(await response.json()).toEqual({ url: "/preview/3000/api/x?q=1", method: "POST", body: "hi", authorization: "Bearer gdt_test", site: "Basic app", mode: "root", host: new URL(server.baseUrl).host })
    expect(response.headers.getSetCookie()).toEqual(["a=1; Path=/"])
    expect(server.requests.at(-1)?.headers["x-gora-protocol-version"]).toBe("1")
    const redirect = await fetch(`${first.url}redirect`, { redirect: "manual" })
    expect(redirect.status).toBe(302)
    expect(redirect.headers.get("location")).toBe("/login")
    expect((await manager.open(3000, "lease-b")).url).toBe(first.url)
  })

  it("refuses foreign Host names (DNS rebinding) and paths that try to leave the preview", async () => {
    manager = make()
    const { localPort } = await manager.open(3000, "lease-a")
    const status = (path: string, host: string) =>
      new Promise<number>((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port: localPort, path, headers: { host } }, (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        })
        req.on("error", reject)
        req.end()
      })
    expect(await status("/", "evil.example")).toBe(421)
    expect(await status("/", `localhost:${localPort}`)).toBe(200)
    expect(await status("//evil.example/trpc", `127.0.0.1:${localPort}`)).toBe(400)
    const before = server.requests.length
    expect(await status("/../trpc/runtime.whoami", `127.0.0.1:${localPort}`)).toBe(200)
    expect(server.requests.slice(before).map((req) => req.url)).toEqual(["/preview/3000/trpc/runtime.whoami"])
  })

  it("forwards WebSocket upgrades and passes refusals on", async () => {
    manager = make()
    const { url } = await manager.open(3000, "lease-a")
    const socket = new WebSocket(`${url.replace("http", "ws")}_next/webpack-hmr`)
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve())
      socket.once("error", reject)
    })
    const reply = new Promise<string>((resolve) => socket.once("message", (data) => resolve(String(data))))
    socket.send("ping")
    expect(await reply).toBe("echo:ping")
    expect(server.requests.at(-1)?.url).toBe("/preview/3000/_next/webpack-hmr")
    socket.close()

    const other = await manager.open(4000, "lease-x")
    const refused = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`${other.url.replace("http", "ws")}hmr`)
      ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0))
      ws.once("error", () => resolve(-1))
    })
    expect(refused).toBe(403)
  })

  it("stops when the last lease is released, unless a socket is still open", async () => {
    manager = make()
    const { url } = await manager.open(3000, "lease-a")
    await manager.open(3000, "lease-b")
    manager.release(3000, "lease-a")
    expect(manager.active()).toEqual([3000])
    const socket = new WebSocket(`${url.replace("http", "ws")}hmr`)
    await new Promise<void>((resolve) => socket.once("open", () => resolve()))
    manager.release(3000, "lease-b")
    expect(manager.active()).toEqual([3000]) // the HMR socket keeps it
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()))
    socket.close()
    await closed
    await new Promise((resolve) => setTimeout(resolve, 20))
    manager.sweep()
    expect(manager.active()).toEqual([])
    await expect(fetch(url)).rejects.toThrow()
  })

  it("drops leases that are not renewed (a closed or crashed window); restarts on the same local port", async () => {
    manager = make({ releaseGraceMs: 1_000, leaseTtlMs: 120_000, idleMs: 600_000 })
    const first = await manager.open(3000, "lease-a")
    clock += 60_000
    await manager.open(3000, "lease-a") // renewed
    clock += 100_000
    manager.sweep()
    expect(manager.active()).toEqual([3000])
    clock += 130_000 // lease expired, grace starts
    manager.sweep()
    expect(manager.active()).toEqual([3000])
    clock += 2_000
    manager.sweep()
    expect(manager.active()).toEqual([])
    const again = await manager.open(3000, "lease-c")
    expect(again.url).toBe(first.url)
    expect((await fetch(again.url)).status).toBe(200)
  })

  it("stops after idle even while a lease is held, and not while traffic flows", async () => {
    manager = make({ leaseTtlMs: Number.MAX_SAFE_INTEGER, idleMs: 600_000 })
    const { url } = await manager.open(3000, "lease-a")
    clock += 500_000
    expect((await fetch(url)).status).toBe(200) // traffic resets the idle clock
    clock += 500_000
    manager.sweep()
    expect(manager.active()).toEqual([3000])
    clock += 100_001
    manager.sweep()
    expect(manager.active()).toEqual([])
  })

  it("answers 503 while the server connection is down", async () => {
    let up = true
    manager = make({ upstream: () => (up ? { baseUrl: server.baseUrl, headers: { authorization: "Bearer gdt_test" } } : null) })
    const { url } = await manager.open(3000, "lease-a")
    up = false
    expect((await fetch(url)).status).toBe(503)
  })
})
