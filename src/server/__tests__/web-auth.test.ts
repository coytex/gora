/**
 * Browser access (src/server/web/): pairing by approval, one-time codes, invitations, the cookie session on /trpc, /trpc-ws
 * and /assets, Origin and csrf rejects, expiry, revocation killing sockets, the terminal switch, static hosting, cookie flags,
 * and that no secret ends up in a URL or a log. Needs better-sqlite3 (Electron's Node): `node scripts/test.mjs src/server/__tests__/web-auth.test.ts`.
 */
import Database from "better-sqlite3"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import WebSocket from "ws"
import { migrateDatabase } from "../../main/lib/db/migrate"
import { createNodeEventSink } from "../../main/runtime/node/events"
import { mergeRouters, router } from "../../main/lib/trpc"
import { DEVICE_PROCEDURE_AREAS } from "../../shared/device-role-map"
import { decideDeviceProcedure, permissionsOf } from "../../shared/device-roles"
import { SERVER_PROTOCOL_VERSION } from "../../shared/server-protocol"
import { DeviceRegistry } from "../auth"
import { createServerHttp, WS_CLOSE_REVOKED, type ServerHttp } from "../http"
import { MemberStore } from "../members"
import { createRuntimeRouter } from "../runtime-router"
import { WEB_COOKIE, WEB_IDLE_MS, WebAuthError, WebAuthService } from "../web/web-auth"
import { webConfigFromEnv } from "../web/web-config"
import { createWebTransport } from "../web/web-http"

let sqlite: Database.Database
let now = 1_800_000_000_000
let registry: DeviceRegistry
let members: MemberStore
let web: WebAuthService
let http: ServerHttp
let base = ""
let origin = ""
let root = ""
let ownerToken = ""
const logs: string[] = []
const dirs: string[] = []

const health = () => ({ serverId: "srv", profileId: "prof", version: "test", protocol: SERVER_PROTOCOL_VERSION, leaseEpoch: 1 }) as never

async function boot(env: Record<string, string> = {}) {
  sqlite = new Database(":memory:")
  migrateDatabase(sqlite)
  now = 1_800_000_000_000
  registry = new DeviceRegistry({ sqlite, now: () => now })
  members = new MemberStore({ sqlite, now: () => now, effects: { invalidateRoles: () => registry.invalidateRoles(), revokeDevice: (id) => { registry.revoke(id) } } })
  sqlite.prepare("UPDATE members SET name = 'Иван', name_source = 'user' WHERE role = 'owner'").run()
  root = mkdtempSync(join(tmpdir(), "gora-web-"))
  dirs.push(root)
  mkdirSync(join(root, "web-assets"))
  writeFileSync(join(root, "index.html"), '<!doctype html><html><head><script>window.__theme=1</script></head><body><div id="root"></div><script type="module" src="/web-assets/app-abc.js"></script></body></html>')
  writeFileSync(join(root, "web-assets", "app-abc.js"), "console.log('app')")
  const config = webConfigFromEnv({ GORA_WEB_ENABLED: "1", GORA_WEB_ROOT: root, ...env }, root)
  web = new WebAuthService({ sqlite, registry, members, config, now: () => now, log: (m) => logs.push(m), serverInfo: () => ({ serverId: "srv", profileId: "prof", protocolVersion: SERVER_PROTOCOL_VERSION }) })
  const owner = registry.create({ label: "Mac", platform: "desktop" })
  ownerToken = owner.token
  const events = createNodeEventSink()
  const appRouter = mergeRouters(router({ runtime: createRuntimeRouter({ registry, members, web, health, events }) }))
  http = createServerHttp({
    router: appRouter,
    registry,
    health,
    bootstrap: async (_req, res) => void res.writeHead(404).end(),
    web: createWebTransport(web),
    log: (m) => logs.push(m),
    keepAliveMs: 60_000,
  })
  await new Promise<void>((resolve) => http.server.listen(0, "127.0.0.1", resolve))
  const port = (http.server.address() as AddressInfo).port
  base = `http://127.0.0.1:${port}`
  origin = base
}

beforeEach(async () => {
  logs.length = 0
  await boot()
})

afterEach(async () => {
  web.stop()
  await http.close()
  sqlite.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", origin, ...headers }, body: JSON.stringify(body) })

const cookieOf = (res: Response): string => (res.headers.get("set-cookie") ?? "").split(";")[0]!

/** Login through a pairing request the owner approves; returns the cookie header, the device id and the csrf value. */
async function pairBrowser(role: "projects" | "viewer" | "owner" = "projects", terminalEnabled = false) {
  const started = await (await post("/web/login/start", {})).json()
  expect(web.listRequests()[0]!.code).toBe(started.code)
  const { deviceId } = web.approve(started.id, { role, terminalEnabled }, null)
  const poll = await post("/web/login/poll", { id: started.id, secret: started.secret })
  expect(await poll.json()).toEqual({ status: "approved" })
  const cookie = cookieOf(poll)
  const session = await (await fetch(`${base}/web/session`, { headers: { cookie } })).json()
  return { cookie, deviceId, csrf: session.csrf as string }
}

const trpcGet = (cookie: string, path = "runtime.access.me", extra: Record<string, string> = {}) =>
  fetch(`${base}/trpc/${path}`, { headers: { cookie, ...extra } })

describe("pairing by approval", () => {
  it("shows a code, waits for the owner, then hands out an HttpOnly cookie once", async () => {
    const started = await post("/web/login/start", {})
    expect(started.status).toBe(201)
    const body = await started.json()
    expect(body.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/)
    expect(await (await post("/web/login/poll", { id: body.id, secret: body.secret })).json()).toEqual({ status: "pending" })
    web.approve(body.id, { role: "projects", terminalEnabled: false }, null)
    const approved = await post("/web/login/poll", { id: body.id, secret: body.secret })
    const set = approved.headers.get("set-cookie")!
    expect(set).toMatch(new RegExp(`^${WEB_COOKIE}=[A-Za-z0-9_-]{40,};`))
    expect(set).toContain("HttpOnly")
    expect(set).toContain("Secure")
    expect(set).toContain("SameSite=Strict")
    expect(set).toContain("Path=/")
    expect(set).not.toMatch(/Domain=/i)
    expect(JSON.stringify(await approved.json())).not.toContain(set.split(";")[0]!.split("=")[1]!)
    expect(await (await post("/web/login/poll", { id: body.id, secret: body.secret })).json()).toEqual({ status: "expired" })
  })

  it("refuses a poll with a wrong secret and reports a denied request", async () => {
    const body = await (await post("/web/login/start", {})).json()
    expect(await (await post("/web/login/poll", { id: body.id, secret: "x".repeat(43) })).json()).toEqual({ status: "expired" })
    web.deny(body.id)
    expect(await (await post("/web/login/poll", { id: body.id, secret: body.secret })).json()).toEqual({ status: "denied" })
  })

  it("lets a request lapse after five minutes", async () => {
    const body = await (await post("/web/login/start", {})).json()
    now += 5 * 60_000 + 1
    expect(await (await post("/web/login/poll", { id: body.id, secret: body.secret })).json()).toEqual({ status: "expired" })
    expect(() => web.approve(body.id, { role: "projects", terminalEnabled: false }, null)).toThrow(WebAuthError)
  })

  it("revokes an approval nobody collected", async () => {
    const body = await (await post("/web/login/start", {})).json()
    const { deviceId } = web.approve(body.id, { role: "projects", terminalEnabled: false }, null)
    now += 5 * 60_000 + 1
    web.sweep()
    expect(registry.get(deviceId)!.revokedAt).not.toBeNull()
  })

  it("creates a web device with the chosen role, audited, never the owner by default", async () => {
    const { deviceId } = await pairBrowser()
    const device = registry.get(deviceId)!
    expect(device.platform).toBe("web")
    expect(device.role.preset).toBe("projects")
    expect(registry.listAudit().some((entry) => entry.action === "paired" && entry.targetId === deviceId && (entry.detail as { via: string }).via === "web-approval")).toBe(true)
  })

  it("limits login starts per client address", async () => {
    let last = 0
    for (let index = 0; index < 9; index += 1) last = (await post("/web/login/start", {})).status
    expect(last).toBe(429)
  })
})

describe("one-time codes", () => {
  it("admits once, then the code is dead; wrong codes lock the address", async () => {
    const { code } = web.createCode({ role: "viewer", terminalEnabled: false, ttlMinutes: 10, createdBy: null })
    const ok = await post("/web/login/code", { code: code.toLowerCase().replace("-", " ") })
    expect(ok.status).toBe(200)
    expect(cookieOf(ok)).toContain(WEB_COOKIE)
    expect((await post("/web/login/code", { code })).status).toBe(401)
    let status = 0
    for (let index = 0; index < 8; index += 1) status = (await post("/web/login/code", { code: "AAAAA-BBBBB" })).status
    expect(status).toBe(429)
  })

  it("expires with its ttl", async () => {
    const { code } = web.createCode({ role: "projects", terminalEnabled: false, ttlMinutes: 5, createdBy: null })
    now += 5 * 60_000 + 1
    expect((await post("/web/login/code", { code })).status).toBe(401)
  })
})

describe("invitations", () => {
  it("a member's invite opens a request; approval gives a member device with the member's role; a deny frees the invite", async () => {
    const created = members.createInvite({ name: "Анна", role: "member", createdBy: members.owner()!.id })
    const started = await post("/web/login/start", { invite: created.code })
    expect(started.status).toBe(201)
    const body = await started.json()
    expect(body.invite).toEqual({ memberName: "Анна" })
    expect(web.listRequests()[0]!.invite).toMatchObject({ memberName: "Анна", role: "member" })
    web.deny(body.id)
    expect(members.getInvite(created.invite.id)!.status).toBe("pending")
    const again = await (await post("/web/login/start", { invite: created.code })).json()
    const { deviceId } = web.approve(again.id, { role: "owner", terminalEnabled: false }, null)
    expect(registry.get(deviceId)!.memberId).toBe(created.member.id)
    const permissions = permissionsOf(registry.roleOf(deviceId)!)
    expect(permissions.areas.settings).toBe("none")
    expect(permissions.areas.chats).toBe("full")
    expect(members.getInvite(created.invite.id)!.status).toBe("used")
  })

  it("refuses a wrong invite", async () => {
    expect((await post("/web/login/start", { invite: "x".repeat(50) })).status).toBe(401)
  })
})

describe("the cookie session", () => {
  it("answers /web/session and tRPC over HTTP", async () => {
    const { cookie, deviceId, csrf } = await pairBrowser()
    const session = await (await fetch(`${base}/web/session`, { headers: { cookie } })).json()
    expect(session).toMatchObject({ authenticated: true, deviceId, serverId: "srv", profileId: "prof", terminalEnabled: false })
    expect(session.csrf).toBe(csrf)
    const me = await (await trpcGet(cookie)).json()
    expect(me.result.data.json.deviceId).toBe(deviceId)
    expect((await fetch(`${base}/web/session`)).status).toBe(401)
    expect((await fetch(`${base}/trpc/runtime.access.me`)).status).toBe(401)
  })

  it("rejects a foreign Origin and a mutation without a valid csrf header", async () => {
    const { cookie, csrf } = await pairBrowser("owner")
    const mutate = (headers: Record<string, string>) =>
      fetch(`${base}/trpc/runtime.webAccess.deny`, { method: "POST", headers: { cookie, "content-type": "application/json", ...headers }, body: JSON.stringify({ json: { requestId: "nope" } }) })
    expect((await mutate({ origin: "https://evil.example", "x-gora-csrf": csrf })).status).toBe(403)
    expect((await mutate({ origin })).status).toBe(403)
    expect((await mutate({ "x-gora-csrf": csrf })).status).toBe(403)
    expect((await mutate({ origin, "x-gora-csrf": "wrong" })).status).toBe(403)
    expect((await mutate({ origin, "x-gora-csrf": csrf })).status).toBe(200)
    expect((await trpcGet(cookie, "runtime.access.me", { origin: "https://evil.example" })).status).toBe(403)
  })

  it("does not judge Bearer clients (desktop, mobile)", async () => {
    const response = await fetch(`${base}/trpc/runtime.access.me`, { headers: { authorization: `Bearer ${ownerToken}`, origin: "https://evil.example" } })
    expect(response.status).toBe(200)
  })

  it("logout needs the csrf, revokes the device and clears the cookie", async () => {
    const { cookie, csrf, deviceId } = await pairBrowser()
    expect((await post("/web/logout", {}, { cookie })).status).toBe(403)
    const out = await post("/web/logout", {}, { cookie, "x-gora-csrf": csrf })
    expect(out.status).toBe(200)
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0")
    expect(registry.get(deviceId)!.revokedAt).not.toBeNull()
    expect((await trpcGet(cookie)).status).toBe(401)
  })

  it("ends after 14 idle days", async () => {
    const first = await pairBrowser()
    now += WEB_IDLE_MS + 1
    expect((await trpcGet(first.cookie)).status).toBe(401)
    expect(registry.get(first.deviceId)!.revokedAt).not.toBeNull()
  })

  it("ends 30 days after the login even when it is used every day", async () => {
    const second = await pairBrowser()
    for (let day = 1; day <= 29; day += 1) {
      now += 86_400_000
      expect((await trpcGet(second.cookie)).status).toBe(200)
    }
    now += 2 * 86_400_000
    expect((await trpcGet(second.cookie)).status).toBe(401)
    expect(registry.get(second.deviceId)!.revokedAt).not.toBeNull()
  })

  it("lets /assets see the cookie session (404 without a handler, not 401)", async () => {
    const { cookie } = await pairBrowser()
    expect((await fetch(`${base}/assets/abcdefgh12`, { headers: { cookie } })).status).toBe(404)
    expect((await fetch(`${base}/assets/abcdefgh12`)).status).toBe(401)
  })
})

describe("WebSocket", () => {
  const open = (headers: Record<string, string>, params: Record<string, unknown>) =>
    new Promise<{ ws: WebSocket; reply: unknown; closed: Promise<number> }>((resolve, reject) => {
      const ws = new WebSocket(`${base.replace("http", "ws")}/trpc-ws?connectionParams=1`, { headers })
      const closed = new Promise<number>((done) => ws.once("close", (code) => done(code)))
      ws.once("error", reject)
      ws.once("unexpected-response", (_req, res) => reject(Object.assign(new Error("rejected"), { status: res.statusCode })))
      ws.once("open", () => {
        if (process.env.WS_DEBUG) console.log("WS open")
        ws.send(JSON.stringify({ method: "connectionParams", data: params }))
        ws.send(JSON.stringify({ id: 1, method: "query", params: { path: "runtime.access.me", input: { json: null } } }))
      })
      ws.on("message", (data) => {
        if (process.env.WS_DEBUG) console.log("WS<-", String(data))
        const message = JSON.parse(String(data))
        if (message.id === 1 || message.error) resolve({ ws, reply: message, closed })
      })
    })

  it("accepts the cookie with the csrf in the params, refuses a foreign or missing Origin", async () => {
    const { cookie, csrf, deviceId } = await pairBrowser()
    const { ws, reply } = await open({ cookie, origin }, { token: "", csrf, protocolVersion: String(SERVER_PROTOCOL_VERSION) })
    expect(JSON.stringify(reply)).toContain(deviceId)
    ws.close()
    await expect(open({ cookie, origin: "https://evil.example" }, { token: "", csrf })).rejects.toMatchObject({ status: 403 })
    await expect(open({ cookie }, { token: "", csrf })).rejects.toMatchObject({ status: 403 })
  })

  it("answers UNAUTHORIZED without the csrf in the params", async () => {
    const { cookie } = await pairBrowser()
    const { ws, reply } = await open({ cookie, origin }, { token: "" })
    expect(JSON.stringify(reply)).toContain("UNAUTHORIZED")
    ws.close()
  })

  it("closes the socket of a revoked device with 4401", async () => {
    const { cookie, csrf, deviceId } = await pairBrowser()
    const { closed } = await open({ cookie, origin }, { token: "", csrf })
    expect(http.connectionCount(deviceId)).toBe(1)
    registry.revoke(deviceId)
    expect(await closed).toBe(WS_CLOSE_REVOKED)
  })
})

describe("terminal off by default", () => {
  const terminalAllowed = (deviceId: string) => decideDeviceProcedure(registry.roleOf(deviceId)!, DEVICE_PROCEDURE_AREAS["terminal.write"]).allowed

  it("closes the terminal for a web device of every role, the owner preset included, until the owner opens it for that device", async () => {
    for (const role of ["projects", "owner"] as const) {
      const { deviceId } = await pairBrowser(role)
      expect(terminalAllowed(deviceId)).toBe(false)
      expect(permissionsOf(registry.roleOf(deviceId)!).areas.terminal).toBe("none")
      web.setTerminal(deviceId, true, null)
      expect(terminalAllowed(deviceId)).toBe(true)
      web.setTerminal(deviceId, false, null)
      expect(terminalAllowed(deviceId)).toBe(false)
    }
  })

  it("leaves non-web devices alone and opens the terminal when approval asked for it", async () => {
    const mac = registry.create({ label: "Mac", platform: "macos" })
    expect(terminalAllowed(mac.device.id)).toBe(true)
    const { deviceId } = await pairBrowser("projects", true)
    expect(terminalAllowed(deviceId)).toBe(true)
  })

  it("restarts the sockets of the device when the switch moves", async () => {
    const { deviceId } = await pairBrowser()
    let changed = 0
    registry.onAccessChanged((id) => { if (id === deviceId) changed += 1 })
    web.setTerminal(deviceId, true, null)
    expect(changed).toBe(1)
  })

  it("keeps webAccess procedures owner-only for a restricted device", async () => {
    const { cookie } = await pairBrowser("projects")
    expect((await trpcGet(cookie, "runtime.webAccess.requests")).status).toBe(403)
  })
})

describe("browser roles (incident 2026-12-05: a code defaulted to the Projects role)", () => {
  const redeem = async (role: "projects" | "viewer" | "owner") => {
    const { code } = web.createCode({ role, terminalEnabled: false, ttlMinutes: 10, createdBy: null })
    const res = await post("/web/login/code", { code })
    expect(res.status).toBe(200)
    const cookie = cookieOf(res)
    const session = await (await fetch(`${base}/web/session`, { headers: { cookie } })).json()
    return { cookie, csrf: session.csrf as string, deviceId: session.deviceId as string }
  }
  const me = async (cookie: string) => (await (await trpcGet(cookie)).json()).result.data.json
  const setRole = (token: { cookie?: string; csrf?: string }, deviceId: string, preset: string) =>
    fetch(`${base}/trpc/runtime.access.setRole`, {
      method: "POST",
      headers: token.cookie ? { cookie: token.cookie, origin, "x-gora-csrf": token.csrf!, "content-type": "application/json" } : { authorization: `Bearer ${ownerToken}`, "content-type": "application/json" },
      body: JSON.stringify({ json: { deviceId, role: { preset } } }),
    })

  it("a code made for the owner admits an owner browser; a team code admits a member role that is not the owner", async () => {
    const self = await redeem("owner")
    expect((await me(self.cookie)).isOwner).toBe(true)
    const team = await redeem("projects")
    const asMember = await me(team.cookie)
    expect(asMember.isOwner).toBe(false)
    expect(asMember.role.preset).toBe("projects")
  })

  it("lists each browser's role and its member's role, so the owner can switch it", async () => {
    const team = await redeem("projects")
    const view = web.listDevices().find((device) => device.deviceId === team.deviceId)!
    expect(view.role.preset).toBe("projects")
    expect([null, "owner"]).toContain(view.memberRole)
  })

  it("the owner promotes a Projects browser in one call; the browser itself cannot", async () => {
    const team = await redeem("projects")
    expect((await setRole(team, team.deviceId, "owner")).status).toBe(403)
    expect((await me(team.cookie)).isOwner).toBe(false)
    expect((await setRole({}, team.deviceId, "owner")).status).toBe(200)
    expect((await me(team.cookie)).isOwner).toBe(true)
    expect((await setRole({}, team.deviceId, "viewer")).status).toBe(200)
    expect((await me(team.cookie)).role.preset).toBe("viewer")
  })

  it("does not let a Projects browser mint codes or approve browsers (owner-only)", async () => {
    const team = await redeem("projects")
    const create = await fetch(`${base}/trpc/runtime.webAccess.createCode`, { method: "POST", headers: { cookie: team.cookie, origin, "x-gora-csrf": team.csrf, "content-type": "application/json" }, body: JSON.stringify({ json: { role: "owner" } }) })
    expect(create.status).toBe(403)
  })
})

describe("origins and proxy", () => {
  it("a code refused for the limit is not stored", () => {
    const codes: string[] = []
    for (let i = 0; i < 50; i++) codes.push(web.createCode({ role: "viewer", terminalEnabled: false, ttlMinutes: 5, createdBy: null }).code)
    expect(() => web.createCode({ role: "viewer", terminalEnabled: false, ttlMinutes: 5, createdBy: null })).toThrow()
    expect((web as unknown as { codes: Map<string, unknown> }).codes.size).toBe(50)
  })

  it("accepts loopback on loopback and the configured origins only", async () => {
    await http.close()
    sqlite.close()
    await boot({ GORA_WEB_ORIGINS: "https://gora.tail1234.ts.net" })
    expect(web.originAllowed("https://gora.tail1234.ts.net", "gora.tail1234.ts.net")).toBe(true)
    expect(web.originAllowed("https://gora.tail1234.ts.net:443", "x")).toBe(true)
    expect(web.originAllowed("https://evil.example", "gora.tail1234.ts.net")).toBe(false)
    expect(web.originAllowed("http://127.0.0.1:5180", "127.0.0.1:5180")).toBe(true)
    expect(web.originAllowed("http://127.0.0.1:5180", "127.0.0.1:4820")).toBe(false)
    expect(web.originAllowed("http://localhost:3000", "localhost:4820")).toBe(false)
    expect(web.originAllowed("http://127.0.0.1:5180", "gora.tail1234.ts.net")).toBe(false)
    expect(web.originAllowed("null", "127.0.0.1")).toBe(false)
    expect(web.originAllowed(undefined, "127.0.0.1")).toBe(false)
  })

  it("reads the client address from X-Forwarded-For only from a trusted private peer", async () => {
    await http.close()
    sqlite.close()
    await boot({ GORA_WEB_TRUST_PROXY: "1" })
    const fake = (peer: string, forwarded?: string) => ({ socket: { remoteAddress: peer }, headers: forwarded ? { "x-forwarded-for": forwarded } : {} }) as never
    expect(web.clientIp(fake("127.0.0.1", "9.9.9.9, 100.64.1.2"))).toBe("100.64.1.2")
    expect(web.clientIp(fake("172.21.0.1", "100.64.1.2"))).toBe("100.64.1.2")
    expect(web.clientIp(fake("8.8.8.8", "100.64.1.2"))).toBe("8.8.8.8")
  })
})

describe("static hosting and headers", () => {
  it("serves /app with a CSP that hashes the inline script, no-cache index, immutable hashed assets, SPA fallback", async () => {
    const index = await fetch(`${base}/app/`)
    expect(index.status).toBe(200)
    expect(index.headers.get("cache-control")).toBe("no-cache")
    const csp = index.headers.get("content-security-policy")!
    expect(csp).toMatch(/script-src 'self' 'wasm-unsafe-eval' 'sha256-[A-Za-z0-9+/=]+'/)
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain("object-src 'none'")
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/)
    expect(index.headers.get("x-content-type-options")).toBe("nosniff")
    expect((await fetch(`${base}/app/projects/42`)).headers.get("content-type")).toContain("text/html")
    const asset = await fetch(`${base}/web-assets/app-abc.js`)
    expect(asset.headers.get("cache-control")).toContain("immutable")
    expect(await asset.text()).toContain("console.log")
    expect((await fetch(`${base}/app/missing.js`)).status).toBe(404)
    expect((await fetch(`${base}/`, { redirect: "manual" })).headers.get("location")).toBe("/app/")
    expect((await fetch(`${base}/app`, { redirect: "manual" })).status).toBe(308)
  })

  it("does not escape the root", async () => {
    for (const path of ["/app/..%2f..%2fetc%2fpasswd", "/app/%2e%2e/%2e%2e/etc/passwd", "/web-assets/%2e%2e/index.html", "/app/%00"]) {
      const response = await fetch(`${base}${path}`)
      expect(await response.text()).not.toContain("root:")
    }
    expect((await fetch(`${base}/app/..%2f..%2fetc%2fpasswd`)).status).toBe(400)
  })

  it("sends HSTS when the operator forces it", async () => {
    await http.close()
    sqlite.close()
    await boot({ GORA_WEB_HSTS: "1" })
    expect((await fetch(`${base}/app/`)).headers.get("strict-transport-security")).toContain("max-age=")
  })

  it("is off when the module is not mounted", async () => {
    await http.close()
    sqlite.close()
    sqlite = new Database(":memory:")
    migrateDatabase(sqlite)
    registry = new DeviceRegistry({ sqlite })
    http = createServerHttp({ router: router({}), registry, health, bootstrap: async (_q, res) => void res.writeHead(404).end(), log: () => {} })
    await new Promise<void>((resolve) => http.server.listen(0, "127.0.0.1", resolve))
    base = `http://127.0.0.1:${(http.server.address() as AddressInfo).port}`
    expect((await fetch(`${base}/app/`)).status).toBe(404)
    expect((await fetch(`${base}/web/session`)).status).toBe(404)
  })
})

describe("no secrets in logs", () => {
  it("keeps tokens, poll secrets and codes out of the log", async () => {
    const started = await (await post("/web/login/start", {})).json()
    web.approve(started.id, { role: "projects", terminalEnabled: false }, null)
    const poll = await post("/web/login/poll", { id: started.id, secret: started.secret })
    const token = cookieOf(poll).split("=")[1]!
    const { code } = web.createCode({ role: "projects", terminalEnabled: false, ttlMinutes: 10, createdBy: null })
    await post("/web/login/code", { code })
    await trpcGet(cookieOf(poll))
    const text = logs.join("\n")
    for (const secret of [token, started.secret, code, code.replace("-", "")]) expect(text).not.toContain(secret)
  })
})
