/**
 * Tickets for header-less page elements (../web-tickets.ts): minted over an authenticated POST, good for one thing
 * each (read URLs, a sandboxed preview mount), re-checked against the device on every use, and never in a handler's URL.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { Readable } from "node:stream"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import WebSocket, { WebSocketServer } from "ws"
import { AssetStore, createMemoryAssetRepository, type AssetRecord } from "../../main/lib/assets/service"
import { publicProcedure, router } from "../../main/lib/trpc"
import { SERVER_PROTOCOL_VERSION, type ServerHealth } from "../../shared/server-protocol"
import { createAssetsHandler } from "../assets"
import type { DeviceRegistry } from "../auth"
import { createServerHttp, type ServerHttp } from "../http"
import type { PreviewPortDecision } from "../../main/lib/preview/preview-ports"
import { createPreviewHandler, PREVIEW_SANDBOX_CSP } from "../preview-http"
import { createWebTickets } from "../web-tickets"

const TOKEN = "device-token-0123456789abcdef"
const PROJECTS_TOKEN = "device-token-projects-0123456789"
const NO_PREVIEW_TOKEN = "device-token-no-preview-0123456789"
const auth = (token = TOKEN) => ({ authorization: `Bearer ${token}` })

const customRole = (levels: Record<string, string>) => ({
  preset: "custom",
  permissions: { areas: { chats: "none", projects: "none", terminal: "none", files: "none", hub: "none", settings: "none", devices: "none", mac: "none", vault: "none", ...levels }, fileScope: "projects" },
})
const roles: Record<string, unknown> = {
  "device-1": { preset: "owner" },
  "device-projects": customRole({ chats: "full", projects: "read", files: "read" }),
  "device-nopreview": customRole({ files: "read" }),
}
let revoked = new Set<string>()
const records: Record<string, { id: string; role: unknown }> = Object.fromEntries(Object.entries(roles).map(([id, role]) => [id, { id, role }]))
const registry = {
  authenticate: (token: string) =>
    token === TOKEN ? records["device-1"] : token === PROJECTS_TOKEN ? records["device-projects"] : token === NO_PREVIEW_TOKEN ? records["device-nopreview"] : null,
  roleOf: (id: string) => (revoked.has(id) ? null : (roles[id] ?? null)),
  get: (id: string) => records[id] ?? null,
  onRevoked: () => () => {},
  onAccessChanged: () => () => {},
} as unknown as DeviceRegistry

const health = (): ServerHealth => ({ serverId: "s", profileId: "p", protocolVersion: SERVER_PROTOCOL_VERSION, leaseEpoch: 1 })

describe("web tickets", () => {
  let root: string
  let store: AssetStore
  let asset: AssetRecord
  let http: ServerHttp
  let base: string
  let dev: Server
  let devPort: number
  const devSeen: IncomingMessage[] = []
  const bytes = Buffer.alloc(3000)
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = i % 251
  let now = 1_000_000
  let tickets: ReturnType<typeof createWebTickets>

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "gora-tickets-"))
    store = new AssetStore({ roots: () => ({ assets: join(root, "data", "assets"), staging: join(root, "staging") }), repo: createMemoryAssetRepository() })
    asset = store.createFromBufferSync({ kind: "diary-attachment", ownerType: "diary-entry", ownerId: "e1", name: "clip.bin", data: bytes })
    dev = createServer((req, res) => {
      devSeen.push(req)
      if (req.url?.startsWith("/page")) {
        res.writeHead(200, { "Content-Type": "text/html" })
        res.end('<script src="/app.js"></script>')
        return
      }
      if (req.url?.startsWith("/redirect")) {
        res.writeHead(302, { Location: "/landing" })
        res.end()
        return
      }
      if (req.url?.startsWith("/cookie")) {
        res.writeHead(200, { "Set-Cookie": "sid=1; Path=/" })
        res.end("ok")
        return
      }
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ url: req.url, authorization: req.headers.authorization ?? null, referer: req.headers.referer ?? null }))
    })
    const wss = new WebSocketServer({ server: dev, path: "/hmr" })
    wss.on("connection", (socket) => socket.send("hello"))
    await new Promise<void>((resolve) => dev.listen(0, "127.0.0.1", resolve))
    devPort = (dev.address() as AddressInfo).port
    tickets = createWebTickets({ registry, now: () => now, portAllowed: async (port) => port === devPort })
    http = createServerHttp({
      router: router({ ping: publicProcedure.query(() => "ok") }),
      registry,
      health,
      bootstrap: async (_req, res) => {
        res.statusCode = 404
        res.end()
      },
      assets: createAssetsHandler({ store, log: () => {} }),
      preview: createPreviewHandler({ decide: async (port): Promise<PreviewPortDecision> => (port === devPort ? { allowed: true, host: "127.0.0.1", projectId: null } : { allowed: false, reason: "not-project" }), log: () => {} }),
      tickets,
      log: () => {},
    })
    await new Promise<void>((resolve) => http.server.listen(0, "127.0.0.1", resolve))
    base = `http://127.0.0.1:${(http.server.address() as AddressInfo).port}`
  })

  afterAll(async () => {
    await http.close()
    await new Promise<void>((resolve) => dev.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  })

  const mint = async (body: unknown, headers: Record<string, string> = auth()) =>
    fetch(`${base}/tickets`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) })

  it("mints only for an authenticated device, only POST, and only a known kind", async () => {
    expect((await mint({ kind: "read" }, {})).status).toBe(401)
    expect((await mint({ kind: "read" }, { authorization: "Bearer nope" })).status).toBe(401)
    expect((await fetch(`${base}/tickets`, { headers: auth() })).status).toBe(405)
    expect((await mint({ kind: "root" })).status).toBe(400)
    expect((await mint({ kind: "preview" })).status).toBe(400)
    expect((await mint({ kind: "preview", port: 80 })).status).toBe(400)
    expect((await mint({ kind: "preview", port: devPort }, auth(NO_PREVIEW_TOKEN))).status).toBe(403)
  })

  it("a read ticket opens an asset with Range, once off the URL, and nothing else", async () => {
    const { ticket } = (await (await mint({ kind: "read" })).json()) as { ticket: string }
    expect(ticket).toMatch(/^[A-Za-z0-9_-]{40,}$/)
    const full = await fetch(`${base}/assets/${asset.id}?gt=${ticket}`)
    expect(full.status).toBe(200)
    expect(Buffer.from(await full.arrayBuffer()).equals(bytes)).toBe(true)
    const part = await fetch(`${base}/assets/${asset.id}?gt=${ticket}`, { headers: { range: "bytes=100-199" } })
    expect(part.status).toBe(206)
    expect(part.headers.get("content-range")).toBe("bytes 100-199/3000")
    expect(Buffer.from(await part.arrayBuffer()).equals(bytes.subarray(100, 200))).toBe(true)
    // Not a write, not another prefix, not the tRPC door.
    expect((await fetch(`${base}/uploads?gt=${ticket}`, { method: "POST" })).status).toBe(401)
    expect((await fetch(`${base}/trpc/ping?gt=${ticket}`)).status).toBe(401)
    expect((await fetch(`${base}/assets/${asset.id}?gt=${ticket}`, { method: "DELETE" })).status).toBe(401)
    expect((await fetch(`${base}/preview/${devPort}/x?gt=${ticket}`)).status).toBe(401)
    // A made-up or malformed ticket is a 401, not a crash.
    expect((await fetch(`${base}/assets/${asset.id}?gt=${"A".repeat(43)}`)).status).toBe(401)
    expect((await fetch(`${base}/assets/${asset.id}?gt=x`)).status).toBe(401)
  })

  it("a read ticket is the same value on renewal and slides, up to the absolute cap", async () => {
    const first = (await (await mint({ kind: "read" })).json()) as { ticket: string; expiresAt: number }
    now += 30 * 60_000
    const again = (await (await mint({ kind: "read" })).json()) as { ticket: string; expiresAt: number }
    expect(again.ticket).toBe(first.ticket)
    expect(again.expiresAt).toBeGreaterThan(first.expiresAt)
    // Idle for two hours: gone.
    now += 2 * 60 * 60_000
    expect((await fetch(`${base}/assets/${asset.id}?gt=${first.ticket}`)).status).toBe(401)
    const fresh = (await (await mint({ kind: "read" })).json()) as { ticket: string }
    expect(fresh.ticket).not.toBe(first.ticket)
    expect((await fetch(`${base}/assets/${asset.id}?gt=${fresh.ticket}`)).status).toBe(200)
  })

  it("a ticket dies with its device and follows its role", async () => {
    const { ticket } = (await (await mint({ kind: "read" }, auth(PROJECTS_TOKEN))).json()) as { ticket: string }
    // The projects reader's role reads diary attachments only through hub: this asset is not theirs, but the door is open.
    expect([200, 404]).toContain((await fetch(`${base}/assets/${asset.id}?gt=${ticket}`)).status)
    revoked = new Set(["device-projects"])
    expect((await fetch(`${base}/assets/${asset.id}?gt=${ticket}`)).status).toBe(401)
    revoked = new Set()
  })

  it("a preview ticket serves the dev server under its own mount, with no token", async () => {
    const minted = (await (await mint({ kind: "preview", port: devPort })).json()) as { ticket: string; mount: string }
    expect(minted.mount).toBe(`/preview-t/${minted.ticket}/${devPort}`)
    const page = await fetch(`${base}${minted.mount}/page`)
    expect(page.status).toBe(200)
    // Root-relative links come back under the SAME mount, so the page's own requests carry the ticket too.
    expect(await page.text()).toBe(`<script src="${minted.mount}/app.js"></script>`)
    const echo = (await (await fetch(`${base}${minted.mount}/api/x?y=1`)).json()) as { url: string; authorization: string | null }
    expect(echo.url).toBe("/api/x?y=1")
    expect(echo.authorization).toBeNull()
    const redirect = await fetch(`${base}${minted.mount}/redirect`, { redirect: "manual" })
    expect(redirect.headers.get("location")).toBe(`${minted.mount}/landing`)
    const cookie = await fetch(`${base}${minted.mount}/cookie`)
    expect(cookie.headers.get("set-cookie")).toContain(`Path=${minted.mount}/`)
    // The bare mount redirects to its slash form, still under the mount.
    const bare = await fetch(`${base}${minted.mount}`, { redirect: "manual" })
    expect(bare.status).toBe(308)
    expect(bare.headers.get("location")).toBe(`${minted.mount}/`)
  })

  it("every browser (prefix mode) preview response is sandboxed by the server, the page's own policy stays", async () => {
    const minted = (await (await mint({ kind: "preview", port: devPort })).json()) as { mount: string }
    const page = await fetch(`${base}${minted.mount}/page`)
    expect(page.headers.get("content-security-policy")).toBe(PREVIEW_SANDBOX_CSP)
    expect(page.headers.get("content-security-policy")).not.toContain("allow-same-origin")
    expect(page.headers.get("referrer-policy")).toBe("no-referrer")
    await page.text()
    // The desktop and phone proxies ask for root mode on an origin of their own: untouched.
    const root = await fetch(`${base}/preview/${devPort}/page`, { headers: { ...auth(), "x-gora-preview-mode": "root" } })
    expect(root.headers.get("content-security-policy")).toBeNull()
    await root.text()
    // A direct, authenticated prefix-mode request (a signed-in tab) is sandboxed too.
    const direct = await fetch(`${base}/preview/${devPort}/page`, { headers: auth() })
    expect(direct.headers.get("content-security-policy")).toBe(PREVIEW_SANDBOX_CSP)
    await direct.text()
  })

  it("a preview ticket is for its port, its kind and nothing in /trpc, /assets or /files", async () => {
    const minted = (await (await mint({ kind: "preview", port: devPort })).json()) as { ticket: string }
    expect((await fetch(`${base}/preview-t/${minted.ticket}/${devPort + 1}/x`)).status).toBe(401)
    expect((await fetch(`${base}/preview-t/${"B".repeat(43)}/${devPort}/x`)).status).toBe(401)
    expect((await fetch(`${base}/assets/${asset.id}?gt=${minted.ticket}`)).status).toBe(401)
    expect((await fetch(`${base}/trpc/ping`, { headers: { cookie: `x=${minted.ticket}` } })).status).toBe(401)
    // A read ticket is not a preview ticket either.
    const read = (await (await mint({ kind: "read" })).json()) as { ticket: string }
    expect((await fetch(`${base}/preview-t/${read.ticket}/${devPort}/x`)).status).toBe(401)
    // The Authorization of the ticketed page never reaches the dev server as the device token.
    const seen = devSeen.at(-1)
    expect(seen?.headers.authorization).toBeUndefined()
  })

  it("a preview ticket slides with use and expires when the page is closed", async () => {
    const minted = (await (await mint({ kind: "preview", port: devPort })).json()) as { ticket: string; mount: string }
    now += 9 * 60_000
    expect((await fetch(`${base}${minted.mount}/x`)).status).toBe(200)
    now += 9 * 60_000
    expect((await fetch(`${base}${minted.mount}/x`)).status).toBe(200)
    now += 11 * 60_000
    expect((await fetch(`${base}${minted.mount}/x`)).status).toBe(401)
  })

  it("the HMR socket upgrades through the mount, and not without a valid ticket", async () => {
    const minted = (await (await mint({ kind: "preview", port: devPort })).json()) as { mount: string }
    const wsBase = base.replace("http", "ws")
    const message = await new Promise<string>((resolve, reject) => {
      const socket = new WebSocket(`${wsBase}${minted.mount}/hmr`)
      socket.on("message", (data) => {
        resolve(String(data))
        socket.close()
      })
      socket.on("error", reject)
    })
    expect(message).toBe("hello")
    const denied = await new Promise<string>((resolve) => {
      const socket = new WebSocket(`${wsBase}/preview-t/${"C".repeat(43)}/${devPort}/hmr`)
      socket.on("unexpected-response", (_req, res) => resolve(String(res.statusCode)))
      socket.on("error", () => resolve("error"))
    })
    expect(denied).toBe("401")
  })
  it("answers the sandboxed frame's CORS needs on the mount, and only there", async () => {
    const { mount } = (await (await mint({ kind: "preview", port: devPort })).json()) as { mount: string }
    const page = await fetch(`${base}${mount}/page`)
    expect(page.headers.get("access-control-allow-origin")).toBe("*")
    expect(page.headers.get("access-control-allow-credentials")).toBeNull()
    const preflight = await fetch(`${base}${mount}/api/x`, { method: "OPTIONS", headers: { "access-control-request-method": "POST", "access-control-request-headers": "content-type" } })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*")
    expect(preflight.headers.get("access-control-allow-headers")).toBe("content-type")
    // A plain token request in the desktop's path form carries no wildcard.
    const plain = await fetch(`${base}/preview/${devPort}/api/x`, { headers: auth() })
    expect(plain.headers.get("access-control-allow-origin")).toBeNull()
    // No ticket, no preflight answer.
    expect((await fetch(`${base}/preview-t/${"a".repeat(43)}/${devPort}/x`, { method: "OPTIONS" })).status).toBe(401)
  })

  it("leaves a dev server's own ?gt= and its encoding alone; only a ticketed read loses it", async () => {
    const echo = (await (await fetch(`${base}/preview/${devPort}/search?q=a%20b+c&gt=5&lt=2`, { headers: auth() })).json()) as { url: string }
    expect(echo.url).toBe("/search?q=a%20b+c&gt=5&lt=2")
    const { mount } = (await (await mint({ kind: "preview", port: devPort })).json()) as { mount: string }
    const viaMount = (await (await fetch(`${base}${mount}/q?gt=5&a=1`)).json()) as { url: string }
    expect(viaMount.url).toBe("/q?gt=5&a=1")
  })

  it("refuses a preview ticket for a port the preview would not open, and caps what one device holds", async () => {
    expect((await mint({ kind: "preview", port: devPort + 1 })).status).toBe(403)
    const unit = createWebTickets({ registry, now: () => now })
    const sizeBefore = unit.size()
    expect(sizeBefore).toBe(0)
    const fakeRes = () => {
      const r = { status: 0, body: "", writeHead(s: number) { r.status = s }, end(b: string) { r.body = b } }
      return r
    }
    const post = (body: unknown) => {
      const stream = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: "POST" })
      return stream as unknown as IncomingMessage
    }
    const device = { id: "device-1", role: roles["device-1"] } as never
    for (let port = 20_000; port < 20_200; port += 1) {
      const res = fakeRes()
      await unit.mint(post({ kind: "preview", port }), res as never, device)
      expect(res.status).toBe(200)
    }
    expect(unit.size()).toBe(64)
  })
})
