/**
 * The OAuth callback of the plugin hub (`GET /plugin-oauth/callback`) and the upload ceiling of plugin archives.
 *  - the route is the one unauthenticated door of the sign-in: the one-use `state` decides; it echoes nothing, is never cached, sends no
 *    referrer, is rate limited, and answers only that exact path with GET;
 *  - a whole sign-in through it against the mock provider connects the plugin, and a repeat of the same callback does nothing;
 *  - `POST /uploads` refuses a plugin archive over 5 MB before anything is staged.
 */
import { createHash } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AssetStore, createMemoryAssetRepository } from "../../main/lib/assets/service"
import { PluginHub } from "../../main/lib/gora-plugins/hub/hub"
import { memoryVault } from "../../main/lib/gora-plugins/hub/vault"
import { startMock, type Mock } from "../../main/lib/gora-plugins/hub/__tests__/mock-servers"
import { publicProcedure, router } from "../../main/lib/trpc"
import { SERVER_PROTOCOL_VERSION, type ServerHealth } from "../../shared/server-protocol"
import type { DeviceRegistry } from "../auth"
import { createServerHttp, type ServerHttp } from "../http"
import { createPluginOAuthHandler } from "../plugin-oauth-http"
import { createUploadsHandler } from "../uploads"

const TOKEN = "device-token-0123456789abcdef"
const registry = { authenticate: (token: string) => (token === TOKEN ? { id: "device-1", role: { preset: "owner" } } : null), roleOf: () => ({ preset: "owner" }), onRevoked: () => () => {}, onAccessChanged: () => () => {} } as unknown as DeviceRegistry
const health = (): ServerHealth => ({ serverId: "s", profileId: "p", protocolVersion: SERVER_PROTOCOL_VERSION, leaseEpoch: 1 })
const ORIGIN = "https://gora.test"

describe("plugin OAuth callback and plugin archive uploads", () => {
  let root: string
  let mock: Mock
  let hub: PluginHub
  let http: ServerHttp
  let base: string
  let clock = 1_800_000_000_000
  let seenFailures: string[] = []

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "gora-plugin-oauth-"))
    mock = await startMock()
    hub = new PluginHub({ vault: memoryVault(), net: { allowPrivate: true }, now: () => clock, connectTimeoutMs: 4000, allowedOrigins: () => [ORIGIN], findServer: async (pluginId, server) => ({ pluginId, server, url: mock.url }) })
    const failAuth = hub.failAuth.bind(hub)
    hub.failAuth = (input) => { seenFailures.push(input.error); failAuth(input) }
    const store = new AssetStore({ roots: () => ({ assets: join(root, "assets"), staging: join(root, "staging") }), repo: createMemoryAssetRepository() })
    http = createServerHttp({
      router: router({ ping: publicProcedure.query(() => "ok") }), registry, health,
      bootstrap: async (_req, res) => { res.statusCode = 404; res.end() },
      uploads: createUploadsHandler({ store, log: () => {} }),
      pluginOauth: createPluginOAuthHandler({ hub: () => hub, now: () => clock }),
      log: () => {},
    })
    await new Promise<void>((resolve) => http.server.listen(0, "127.0.0.1", resolve))
    base = `http://127.0.0.1:${(http.server.address() as AddressInfo).port}`
  })
  afterAll(async () => { await http.close(); await mock.close(); rmSync(root, { recursive: true, force: true }) })

  const begin = async () => {
    const begun = await hub.beginAuth({ pluginId: "juice", server: "juice", redirect: "web", origin: ORIGIN })
    return { begun, back: await mock.authorize(begun.authUrl!) }
  }
  const callback = (query: string, init: RequestInit = {}) => fetch(`${base}/plugin-oauth/callback?${query}`, init)

  it("completes a sign-in without any device token, and answers a static page that echoes nothing", async () => {
    clock += 120_000 // a new rate-limit window
    const { begun, back } = await begin()
    const response = await callback(`code=${back.code}&state=${encodeURIComponent(back.state)}&x=%3Cscript%3Ealert(1)%3C/script%3E`)
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain("Плагин подключён")
    expect(html).not.toContain(back.code)
    expect(html).not.toContain(back.state)
    expect(html).not.toContain("alert(1)")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("referrer-policy")).toBe("no-referrer")
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'")
    expect(response.headers.get("x-content-type-options")).toBe("nosniff")
    expect(hub.flowStatus(begun.flowId).state).toBe("done")
    expect(await hub.status("juice", "juice")).toMatchObject({ status: "connected" })
  })

  it("a repeat of the same callback (a refresh, a replay) does nothing", async () => {
    clock += 120_000
    const { back } = await begin()
    const query = `code=${back.code}&state=${encodeURIComponent(back.state)}`
    expect((await callback(query)).status).toBe(200)
    const again = await callback(query)
    expect(again.status).toBe(400)
    expect(await again.text()).toContain("Не получилось")
  })

  it("refuses a state it does not know, a missing state or code, and a provider error, without leaking why", async () => {
    clock += 120_000
    expect((await callback("code=abc&state=forged-forged-forged-forged-forged")).status).toBe(400)
    expect((await callback("code=abc")).status).toBe(400)
    expect((await callback("state=only-a-state-only-a-state-only-a-state")).status).toBe(400)
    const { begun } = await begin()
    const state = new URL(begun.authUrl!).searchParams.get("state")!
    seenFailures = []
    const refused = await callback(`error=access_denied&state=${encodeURIComponent(state)}`)
    expect(refused.status).toBe(400)
    expect(await refused.text()).not.toContain("access_denied")
    expect(seenFailures).toEqual(["the provider refused"])
    expect(hub.flowStatus(begun.flowId).state).toBe("failed")
  })

  it("an expired state (ten minutes) is refused and the flow is marked expired", async () => {
    clock += 120_000
    const { begun, back } = await begin()
    clock += 11 * 60_000
    const response = await callback(`code=${back.code}&state=${encodeURIComponent(back.state)}`)
    expect(response.status).toBe(400)
    expect(hub.flowStatus(begun.flowId).state).toBe("expired")
  })

  it("answers only that path with GET (the rest is 404), and over-long input is refused", async () => {
    clock += 120_000
    expect((await fetch(`${base}/plugin-oauth/other`)).status).toBe(404)
    expect((await fetch(`${base}/plugin-oauth/callback`, { method: "POST", body: "x" })).status).toBe(404)
    expect((await callback(`code=${"c".repeat(4001)}&state=${"s".repeat(40)}`)).status).toBe(400)
    expect((await callback(`code=abc&state=${"s".repeat(201)}`)).status).toBe(400)
  })

  it("is rate limited", async () => {
    clock += 120_000
    const statuses: number[] = []
    for (let i = 0; i < 40; i++) statuses.push((await callback("code=a&state=zzzzzzzzzzzzzzzzzzzzzzzz")).status)
    expect(statuses.slice(0, 30).every((status) => status === 400)).toBe(true)
    expect(statuses.slice(30).every((status) => status === 429)).toBe(true)
    clock += 61_000
    expect((await callback("code=a&state=zzzzzzzzzzzzzzzzzzzzzzzz")).status).toBe(400)
  })

  it("the other routes of the server still need a device token", async () => {
    expect((await fetch(`${base}/uploads`, { method: "POST" })).status).toBe(401)
  })

  it("refuses to stage a plugin archive over 5 MB, accepts one under it, and leaves other kinds to the usual ceiling", async () => {
    const post = (body: object) => fetch(`${base}/uploads`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) })
    const sha = createHash("sha256").update("x").digest("hex")
    const over = await post({ kind: "plugin-zip", name: "big.zip", size: 5 * 1024 * 1024 + 1, sha256: sha })
    expect(over.status).toBe(413)
    expect((await post({ kind: "plugin-zip", name: "ok.zip", size: 40_000, sha256: sha })).status).toBe(201)
    expect((await post({ kind: "other-kind", name: "big.bin", size: 6 * 1024 * 1024, sha256: sha })).status).toBe(201)
  })
})
