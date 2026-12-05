/**
 * `/preview/<port>`: the server's dev-server proxy (../preview-http.ts) against
 * a real HTTP + WebSocket test server on a random port, the rewriting rules,
 * and the transport's role gating (../http.ts).
 */
import type Database from "better-sqlite3"
import { readFileSync } from "node:fs"
import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import WebSocket, { WebSocketServer } from "ws"
import { router } from "../../main/lib/trpc"
import { createNodeEventSink } from "../../main/runtime/node/events"
import { PREVIEW_MODE_HEADER, PREVIEW_STATUS_REFUSED, PREVIEW_STATUS_UNAVAILABLE } from "../../shared/preview-proxy"
import { SERVER_PROTOCOL_VERSION, type ServerHealth } from "../../shared/server-protocol"
import { DeviceRegistry } from "../auth"
import { createServerHttp, type ServerHttp } from "../http"
import { acceptsGzip, createPreviewHandler, rewriteHtml, rewriteLocation, rewriteSetCookie, shouldGzip, upstreamRequestHeaders } from "../preview-http"
import { createRuntimeRouter } from "../runtime-router"
import { PreviewProxyManager } from "../../main/server-connection/preview-proxy"

const BIG_JS = `export const rows = [${Array.from({ length: 800 }, (_, i) => `"row ${i}"`).join(",")}]\n`
const BIG_PAGE = `<!doctype html><script type="module" src="/src/main.tsx"></script>${"<p>Каталог сладостей</p>".repeat(200)}`

/** A dev server stand-in: echoes requests, redirects, sets cookies, serves HTML and an HMR-like WebSocket echo. */
async function startDevServer() {
  const seen: IncomingMessage[] = []
  const server: Server = createServer((req, res) => {
    seen.push(req)
    const url = new URL(req.url ?? "/", "http://x")
    if (url.pathname === "/redirect-absolute") {
      res.writeHead(307, { Location: `http://localhost:${port}/login?next=%2F` })
      return res.end()
    }
    if (url.pathname === "/redirect-root") {
      res.writeHead(302, { Location: "/dashboard" })
      return res.end()
    }
    if (url.pathname === "/redirect-away") {
      res.writeHead(302, { Location: "https://example.com/x" })
      return res.end()
    }
    if (url.pathname === "/cookie") {
      res.writeHead(200, { "Set-Cookie": ["sid=1; Path=/; Domain=localhost; HttpOnly", "theme=dark"] })
      return res.end("ok")
    }
    if (url.pathname === "/page") {
      res.writeHead(200, { "Content-Type": "text/html" })
      return res.end('<script src="/_next/static/app.js"></script><a href="/about">a</a><a href="//cdn.example/x">c</a><img src="logo.png">')
    }
    if (url.pathname === "/big.js") {
      res.writeHead(200, { "Content-Type": "text/javascript", "Content-Length": String(Buffer.byteLength(BIG_JS)), ETag: '"abc"' })
      return res.end(BIG_JS)
    }
    if (url.pathname === "/bigpage") {
      res.writeHead(200, { "Content-Type": "text/html" })
      return res.end(BIG_PAGE)
    }
    let body = ""
    req.on("data", (chunk) => (body += chunk))
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "application/json", Connection: "keep-alive" })
      res.end(JSON.stringify({ method: req.method, url: req.url, host: req.headers.host, origin: req.headers.origin ?? null, referer: req.headers.referer ?? null, authorization: req.headers.authorization ?? null, gora: Object.keys(req.headers).filter((name) => name.startsWith("x-gora")), body }))
    })
  })
  const wss = new WebSocketServer({ server, path: "/_next/webpack-hmr" })
  const upgrades: IncomingMessage[] = []
  wss.on("connection", (socket, req) => {
    upgrades.push(req)
    socket.send(JSON.stringify({ hello: req.headers.origin ?? null, protocol: socket.protocol }))
    socket.on("message", (data) => socket.send(`echo:${data}`))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as AddressInfo).port
  return {
    port,
    seen,
    upgrades,
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of wss.clients) client.terminate()
        wss.close()
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

describe("rewriting", () => {
  it("Location: the dev server's own absolute URLs become paths; prefix mode moves paths under /preview/<port>", () => {
    const self = ["localhost", "127.0.0.1", "172.21.0.5"]
    expect(rewriteLocation("http://localhost:3000/login?next=%2F#x", 3000, "root", self)).toBe("/login?next=%2F#x")
    expect(rewriteLocation("http://172.21.0.5:3000/a", 3000, "root", self)).toBe("/a")
    expect(rewriteLocation("http://[::1]:3000/a", 3000, "root", [...self, "::1"])).toBe("/a")
    // An agent's Docker app: its address counts as the dev server itself only when it is passed as a self host.
    expect(rewriteLocation("http://172.21.0.1:20100/a?x=1", 20100, "prefix", [...self, "172.21.0.1"])).toBe("/preview/20100/a?x=1")
    expect(rewriteLocation("http://172.21.0.1:20100/a", 20100, "root", self)).toBe("http://172.21.0.1:20100/a")
    expect(rewriteLocation("http://172.21.0.1:20101/a", 20100, "root", [...self, "172.21.0.1"])).toBe("http://172.21.0.1:20101/a")
    expect(rewriteLocation("http://localhost:3000/a", 3000, "prefix", self)).toBe("/preview/3000/a")
    expect(rewriteLocation("/dashboard", 3000, "prefix", self)).toBe("/preview/3000/dashboard")
    expect(rewriteLocation("/dashboard", 3000, "root", self)).toBe("/dashboard")
    expect(rewriteLocation("next", 3000, "prefix", self)).toBe("next")
    expect(rewriteLocation("http://localhost:5173/a", 3000, "root", self)).toBe("http://localhost:5173/a")
    expect(rewriteLocation("https://example.com/x", 3000, "root", self)).toBe("https://example.com/x")
  })

  it("Set-Cookie loses Domain; prefix mode scopes the path", () => {
    expect(rewriteSetCookie("sid=1; Path=/; Domain=localhost; HttpOnly", 3000, "root")).toBe("sid=1; Path=/; HttpOnly")
    expect(rewriteSetCookie("sid=1; Path=/app; Domain=.localhost", 3000, "prefix")).toBe("sid=1; Path=/preview/3000/app")
    expect(rewriteSetCookie("theme=dark", 3000, "prefix")).toBe("theme=dark; Path=/preview/3000/")
  })

  it("HTML in prefix mode: root-relative links only", () => {
    expect(rewriteHtml('<script src="/_next/a.js"></script><a href="/x">x</a><a href="//cdn/x">c</a><img src="a.png"><form action=\'/f\'>', 3000)).toBe(
      '<script src="/preview/3000/_next/a.js"></script><a href="/preview/3000/x">x</a><a href="//cdn/x">c</a><img src="a.png"><form action=\'/preview/3000/f\'>',
    )
  })

  it("request headers: Host and Origin say localhost:<port>, the token and Gora's headers stay behind", () => {
    const headers = upstreamRequestHeaders(
      { host: "127.0.0.1:41234", origin: "http://127.0.0.1:41234", referer: "http://127.0.0.1:41234/a?b=1", authorization: "Bearer gdt_secret", "x-gora-protocol-version": "1", "x-forwarded-for": "1.2.3.4", connection: "keep-alive", cookie: "sid=1" },
      3000,
      "root",
    )
    expect(headers).toEqual({ host: "localhost:3000", origin: "http://localhost:3000", referer: "http://localhost:3000/a?b=1", cookie: "sid=1" })
    const upgrade = upstreamRequestHeaders({ host: "x", connection: "Upgrade", upgrade: "websocket", "sec-websocket-key": "k", authorization: "Bearer t" }, 3000, "root", true)
    expect(upgrade).toEqual({ host: "localhost:3000", connection: "Upgrade", upgrade: "websocket", "sec-websocket-key": "k" })
  })

  it("request headers: the Gora session cookie never reaches the dev server, its own cookies do", () => {
    const headers = upstreamRequestHeaders({ host: "x", cookie: "a=1; __Host-gora_web=SECRET; b=2" }, 3000, "root")
    expect(headers.cookie).toBe("a=1; b=2")
    expect(upstreamRequestHeaders({ host: "x", cookie: "__Host-gora_web=SECRET" }, 3000, "root", true).cookie).toBeUndefined()
  })

  it("request headers: the page's own Authorization comes back from the Gora header, the device token never does", () => {
    const headers = upstreamRequestHeaders({ host: "x", authorization: "Bearer gdt_secret", "x-gora-preview-authorization": "Bearer app-token" }, 3000, "root")
    expect(headers).toEqual({ host: "localhost:3000", authorization: "Bearer app-token" })
    expect(upstreamRequestHeaders({ host: "x", authorization: "Bearer gdt_secret" }, 3000, "root")).toEqual({ host: "localhost:3000" })
    const upgrade = upstreamRequestHeaders({ host: "x", connection: "Upgrade", upgrade: "websocket", authorization: "Bearer t", "x-gora-preview-authorization": "Bearer ws" }, 3000, "root", true)
    expect(upgrade.authorization).toBe("Bearer ws")
  })
})

describe("gzip on the way to the device", () => {
  it("reads Accept-Encoding: gzip or *, never with q=0", () => {
    expect(acceptsGzip("gzip, deflate, br")).toBe(true)
    expect(acceptsGzip("br;q=1, gzip;q=0.5")).toBe(true)
    expect(acceptsGzip("*")).toBe(true)
    expect(acceptsGzip("gzip;q=0")).toBe(false)
    expect(acceptsGzip("identity")).toBe(false)
    expect(acceptsGzip(undefined)).toBe(false)
    expect(acceptsGzip(["deflate", "gzip"])).toBe(true)
  })

  it("compresses plain text bodies only", () => {
    const ok = { method: "GET", acceptEncoding: "gzip", status: 200, headers: { "content-type": "text/javascript", "content-length": "20000" } }
    expect(shouldGzip(ok)).toBe(true)
    expect(shouldGzip({ ...ok, headers: { "content-type": "application/json" } })).toBe(true)
    expect(shouldGzip({ ...ok, method: "HEAD" })).toBe(false)
    expect(shouldGzip({ ...ok, status: 304 })).toBe(false)
    expect(shouldGzip({ ...ok, status: 206 })).toBe(false)
    expect(shouldGzip({ ...ok, acceptEncoding: "identity" })).toBe(false)
    expect(shouldGzip({ ...ok, headers: { ...ok.headers, "content-encoding": "br" } })).toBe(false)
    expect(shouldGzip({ ...ok, headers: { "content-type": "image/png" } })).toBe(false)
    expect(shouldGzip({ ...ok, headers: { "content-type": "text/event-stream" } })).toBe(false)
    expect(shouldGzip({ ...ok, headers: { ...ok.headers, "content-length": "300" } })).toBe(false)
    expect(shouldGzip({ ...ok, headers: { ...ok.headers, "cache-control": "no-transform" } })).toBe(false)
  })
})

describe("/preview through the transport", () => {
  const MIGRATIONS = ["0038_api_devices.sql", "0057_device_roles.sql"].map((file) => readFileSync(join(process.cwd(), "drizzle", file), "utf8")).join("\n") + "\nALTER TABLE api_devices ADD member_id text;"
  let sqlite: Database.Database
  let registry: DeviceRegistry
  let http: ServerHttp
  let base: string
  let dev: Awaited<ReturnType<typeof startDevServer>>
  let closedPort: number
  const tokens: Record<"owner" | "projects" | "viewer" | "hub", string> = { owner: "", projects: "", viewer: "", hub: "" }
  const allowed = new Set<number>()

  beforeAll(async () => {
    const Sqlite = (await import("better-sqlite3")).default
    sqlite = new Sqlite(":memory:")
    sqlite.exec(MIGRATIONS)
    registry = new DeviceRegistry({ sqlite })
    tokens.owner = registry.create({ label: "Mac", platform: "darwin" }).token
    tokens.projects = registry.create({ label: "Laptop", platform: "darwin", role: { preset: "projects" } }).token
    tokens.viewer = registry.create({ label: "Tablet", platform: "ios", role: { preset: "viewer" } }).token
    tokens.hub = registry.create({ label: "Phone", platform: "android", role: { preset: "custom", permissions: { areas: { chats: "full", projects: "none", terminal: "none", files: "none", hub: "full", personal: "none", team: "none", settings: "none", devices: "none", mac: "none", vault: "none" }, fileScope: "projects" } } }).token
    dev = await startDevServer()
    // A port nothing listens on: bind, note, close.
    const probe = createServer()
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve))
    closedPort = (probe.address() as AddressInfo).port
    await new Promise<void>((resolve) => probe.close(() => resolve()))
    allowed.add(dev.port)
    allowed.add(closedPort)
    const health = (): ServerHealth => ({ serverId: "s", profileId: "p", protocolVersion: SERVER_PROTOCOL_VERSION, leaseEpoch: 1 })
    const preview = createPreviewHandler({
      decide: async (port) => (port === 4820 ? { allowed: false, reason: "reserved" } : allowed.has(port) ? { allowed: true, host: "127.0.0.1" } : { allowed: false, reason: "not-project" }),
      log: () => {},
    })
    http = createServerHttp({
      router: router({ runtime: createRuntimeRouter({ registry, health, events: createNodeEventSink() }) }),
      registry,
      health,
      bootstrap: async (_req, res) => void res.end(),
      preview,
      log: () => {},
    })
    await new Promise<void>((resolve) => http.server.listen(0, "127.0.0.1", resolve))
    base = `http://127.0.0.1:${(http.server.address() as AddressInfo).port}`
  })

  afterAll(async () => {
    await http.close()
    await dev.close()
    sqlite.close()
  })

  const get = (path: string, token: string | null = tokens.owner, init: RequestInit = {}) =>
    fetch(`${base}${path}`, { redirect: "manual", ...init, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) } })

  it("forwards HTTP with method, path, query and body; Host and Origin are the dev server's own; no token upstream", async () => {
    const response = await get(`/preview/${dev.port}/api/echo?x=1&y=%2F`, tokens.owner, {
      method: "POST",
      body: "hello",
      headers: { origin: base, [PREVIEW_MODE_HEADER]: "root", "content-type": "text/plain" },
    })
    expect(response.status).toBe(200)
    const echo = await response.json()
    expect(echo).toMatchObject({ method: "POST", url: "/api/echo?x=1&y=%2F", host: `localhost:${dev.port}`, origin: `http://localhost:${dev.port}`, authorization: null, gora: [], body: "hello" })
  })

  it("gzips a dev server's scripts for a client that takes gzip, and leaves them raw for one that does not", async () => {
    const zipped = await get(`/preview/${dev.port}/big.js`, tokens.owner, { headers: { [PREVIEW_MODE_HEADER]: "root", "accept-encoding": "gzip" } })
    expect(zipped.status).toBe(200)
    expect(zipped.headers.get("content-encoding")).toBe("gzip")
    expect(zipped.headers.get("vary")).toMatch(/Accept-Encoding/i)
    expect(zipped.headers.get("etag")).toBe('W/"abc"')
    expect(await zipped.text()).toBe(BIG_JS)
    const raw = await get(`/preview/${dev.port}/big.js`, tokens.owner, { headers: { [PREVIEW_MODE_HEADER]: "root", "accept-encoding": "identity" } })
    expect(raw.headers.get("content-encoding")).toBeNull()
    expect(raw.headers.get("content-length")).toBe(String(Buffer.byteLength(BIG_JS)))
    expect(await raw.text()).toBe(BIG_JS)
  })

  it("gzips a rewritten page in prefix mode, links moved under /preview/<port>", async () => {
    const response = await get(`/preview/${dev.port}/bigpage`, tokens.owner, { headers: { "accept-encoding": "gzip" } })
    expect(response.headers.get("content-encoding")).toBe("gzip")
    const html = await response.text()
    expect(html).toContain(`src="/preview/${dev.port}/src/main.tsx"`)
    expect(html.length).toBeGreaterThan(1000)
  })

  it("redirects /preview/<port> to its trailing slash", async () => {
    const response = await get(`/preview/${dev.port}?a=1`)
    expect(response.status).toBe(308)
    expect(response.headers.get("location")).toBe(`/preview/${dev.port}/?a=1`)
  })

  it("rewrites redirects and cookies for the root-mode desktop proxy and for direct (prefix) use", async () => {
    const root = { headers: { [PREVIEW_MODE_HEADER]: "root" } }
    expect((await get(`/preview/${dev.port}/redirect-absolute`, tokens.owner, root)).headers.get("location")).toBe("/login?next=%2F")
    expect((await get(`/preview/${dev.port}/redirect-root`, tokens.owner, root)).headers.get("location")).toBe("/dashboard")
    expect((await get(`/preview/${dev.port}/redirect-away`, tokens.owner, root)).headers.get("location")).toBe("https://example.com/x")
    expect((await get(`/preview/${dev.port}/redirect-absolute`)).headers.get("location")).toBe(`/preview/${dev.port}/login?next=%2F`)
    expect((await get(`/preview/${dev.port}/redirect-root`)).headers.get("location")).toBe(`/preview/${dev.port}/dashboard`)
    expect((await get(`/preview/${dev.port}/cookie`, tokens.owner, root)).headers.getSetCookie()).toEqual(["sid=1; Path=/; HttpOnly", "theme=dark"])
    expect((await get(`/preview/${dev.port}/cookie`)).headers.getSetCookie()).toEqual([`sid=1; Path=/preview/${dev.port}/; HttpOnly`, `theme=dark; Path=/preview/${dev.port}/`])
    expect(await (await get(`/preview/${dev.port}/page`)).text()).toContain(`src="/preview/${dev.port}/_next/static/app.js"`)
    expect(await (await get(`/preview/${dev.port}/page`, tokens.owner, root)).text()).toContain('src="/_next/static/app.js"')
  })

  it("refuses 4820 and non-project ports, and says when nothing listens", async () => {
    for (const port of [4820, 6553]) {
      const response = await get(`/preview/${port}/`)
      expect(response.status, String(port)).toBe(403)
      expect(response.statusText).toBe(PREVIEW_STATUS_REFUSED)
    }
    const down = await get(`/preview/${closedPort}/`)
    expect(down.status).toBe(502)
    expect(down.statusText).toBe(PREVIEW_STATUS_UNAVAILABLE)
  })

  it("role gating: a token is required, the projects area opens it, read-only roles get pages but not writes", async () => {
    expect((await get(`/preview/${dev.port}/`, null)).status).toBe(401)
    expect((await get(`/preview/${dev.port}/`, "gdt_not_a_token")).status).toBe(401)
    expect((await get(`/preview/${dev.port}/`, tokens.projects)).status).toBe(200)
    expect((await get(`/preview/${dev.port}/`, tokens.projects, { method: "POST", body: "x" })).status).toBe(200)
    expect((await get(`/preview/${dev.port}/`, tokens.viewer)).status).toBe(200)
    const viewerPost = await get(`/preview/${dev.port}/`, tokens.viewer, { method: "POST", body: "x" })
    expect(viewerPost.status).toBe(403)
    expect(await viewerPost.json()).toMatchObject({ cause: "DEVICE_ROLE_FORBIDDEN", area: "projects" })
    const hub = await get(`/preview/${dev.port}/`, tokens.hub)
    expect(hub.status).toBe(403)
    expect(await hub.json()).toMatchObject({ cause: "DEVICE_ROLE_FORBIDDEN", reason: "area", area: "projects" })
  })

  const wsUrl = (port: number) => `${base.replace("http", "ws")}/preview/${port}/_next/webpack-hmr?id=1`
  const openSocket = (port: number, token: string | null, protocols?: string[]) =>
    new Promise<{ socket: WebSocket; first: string } | { status: number }>((resolve) => {
      const socket = new WebSocket(wsUrl(port), protocols, { headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), origin: "http://127.0.0.1:41234", [PREVIEW_MODE_HEADER]: "root" } })
      socket.once("message", (data) => resolve({ socket, first: String(data) }))
      socket.once("unexpected-response", (_req, res) => resolve({ status: res.statusCode ?? 0 }))
      socket.once("error", () => resolve({ status: -1 }))
    })

  it("forwards WebSocket upgrades both ways (HMR), with the subprotocol and the dev server's own Origin", async () => {
    const opened = await openSocket(dev.port, tokens.owner, ["vite-hmr"])
    if (!("socket" in opened)) throw new Error(`upgrade failed: ${opened.status}`)
    expect(JSON.parse(opened.first)).toEqual({ hello: `http://localhost:${dev.port}`, protocol: "vite-hmr" })
    const reply = new Promise<string>((resolve) => opened.socket.once("message", (data) => resolve(String(data))))
    opened.socket.send("ping")
    expect(await reply).toBe("echo:ping")
    expect(dev.upgrades.at(-1)?.headers.authorization).toBeUndefined()
    expect(dev.upgrades.at(-1)?.url).toBe("/_next/webpack-hmr?id=1")
    opened.socket.close()
  })

  it("refuses upgrades without a token, for read-only roles and for non-project ports", async () => {
    expect(await openSocket(dev.port, null)).toEqual({ status: 401 })
    expect(await openSocket(dev.port, tokens.viewer)).toEqual({ status: 403 })
    expect(await openSocket(dev.port, tokens.hub)).toEqual({ status: 403 })
    expect(await openSocket(4820, tokens.owner)).toEqual({ status: 403 })
    expect(await openSocket(6553, tokens.owner)).toEqual({ status: 403 })
    expect(await openSocket(closedPort, tokens.owner)).toEqual({ status: 502 })
  })

  it("end to end: the desktop's local proxy serves the dev server at its own root, HMR socket included", async () => {
    const manager = new PreviewProxyManager({
      upstream: () => ({ baseUrl: base, headers: { authorization: `Bearer ${tokens.owner}`, "x-gora-protocol-version": String(SERVER_PROTOCOL_VERSION) } }),
      preferredLocalPort: () => 0,
      log: () => {},
    })
    try {
      const { url } = await manager.open(dev.port, "lease-e2e")
      const page = await fetch(`${url}page`)
      expect(await page.text()).toContain('src="/_next/static/app.js"') // unchanged: the page lives at the root
      const redirect = await fetch(`${url}redirect-absolute`, { redirect: "manual" })
      expect(redirect.headers.get("location")).toBe("/login?next=%2F")
      const echo = await (await fetch(`${url}api?x=1`, { headers: { origin: url.replace(/\/$/, "") } })).json()
      expect(echo).toMatchObject({ url: "/api?x=1", host: `localhost:${dev.port}`, origin: `http://localhost:${dev.port}`, authorization: null })

      const socket = new WebSocket(`${url.replace("http", "ws")}_next/webpack-hmr?id=2`, ["vite-hmr"], { headers: { origin: url.replace(/\/$/, "") } })
      const first = await new Promise<string>((resolve, reject) => {
        socket.once("message", (data) => resolve(String(data)))
        socket.once("error", reject)
      })
      expect(JSON.parse(first)).toEqual({ hello: `http://localhost:${dev.port}`, protocol: "vite-hmr" })
      const reply = new Promise<string>((resolve) => socket.once("message", (data) => resolve(String(data))))
      socket.send("update")
      expect(await reply).toBe("echo:update")
      socket.close()

      // A port the server refuses stays refused through the local proxy.
      const refused = await manager.open(4820, "lease-e2e")
      const response = await fetch(refused.url)
      expect(response.status).toBe(403)
      expect(response.statusText).toBe(PREVIEW_STATUS_REFUSED)
    } finally {
      await manager.closeAll()
    }
  })

  it("cuts a device's preview sockets when it is revoked", async () => {
    const { token, device } = registry.create({ label: "Spare", platform: "darwin" })
    const opened = await openSocket(dev.port, token)
    if (!("socket" in opened)) throw new Error("upgrade failed")
    const closed = new Promise<void>((resolve) => opened.socket.once("close", () => resolve()))
    registry.revoke(device.id)
    await closed
  })
})
