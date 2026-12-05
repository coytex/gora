import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { LOOPBACK_REDIRECT, HubError, PluginHub } from "../hub"
import { FLOW_TTL_MS } from "../flows"
import { memoryVault } from "../vault"
import { MOCK_KEY, startMock, type Mock } from "./mock-servers"

let mock: Mock
let vault: ReturnType<typeof memoryVault>
let clock = 1_800_000_000_000
const ORIGIN = "https://gora.test"

const makeHub = (net: object = { allowPrivate: true }) => new PluginHub({
  vault, net, now: () => clock, connectTimeoutMs: 4000,
  findServer: async (pluginId, server) => (pluginId === "juice" && server === "juice" ? { pluginId, server, url: mock.url } : null),
  allowedOrigins: () => [ORIGIN],
})

async function signIn(hub: PluginHub, redirect: "web" | "loopback" = "web") {
  const begun = await hub.beginAuth({ pluginId: "juice", server: "juice", redirect, origin: ORIGIN })
  const back = await mock.authorize(begun.authUrl!)
  await hub.completeAuth({ code: back.code, state: back.state })
  return { begun, back }
}

beforeEach(async () => { mock = await startMock(); vault = memoryVault(); clock = 1_800_000_000_000 })
afterEach(async () => { await mock.close() })

describe("OAuth 2.1 sign-in (against the mock provider)", () => {
  it("discovers, registers a client and builds the authorization address with PKCE, state and resource", async () => {
    const hub = makeHub()
    const begun = await hub.beginAuth({ pluginId: "juice", server: "juice", redirect: "web", origin: ORIGIN })
    const url = new URL(begun.authUrl!)
    expect(url.origin + url.pathname).toBe(`${mock.base}/authorize`)
    expect(url.searchParams.get("response_type")).toBe("code")
    expect(url.searchParams.get("code_challenge_method")).toBe("S256")
    expect(url.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(url.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/plugin-oauth/callback`)
    expect(url.searchParams.get("resource")).toBe(mock.url)
    expect(url.searchParams.get("state")!.length).toBeGreaterThanOrEqual(32)
    expect(url.searchParams.get("client_id")).toBe("client-1")
    expect(mock.log.registrations).toHaveLength(1)
    expect(mock.log.registrations[0]).toMatchObject({ client_name: "Gora", redirect_uris: [`${ORIGIN}/plugin-oauth/callback`], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"] })
    expect(hub.flowStatus(begun.flowId)).toEqual({ state: "pending", error: null })
  })

  it("the desktop uses the loopback address", async () => {
    const hub = makeHub()
    const begun = await hub.beginAuth({ pluginId: "juice", server: "juice", redirect: "loopback" })
    expect(new URL(begun.authUrl!).searchParams.get("redirect_uri")).toBe(LOOPBACK_REDIRECT)
    expect(mock.log.registrations[0]!.redirect_uris).toEqual([LOOPBACK_REDIRECT])
  })

  it("refuses an origin that is not on the owner's allowlist (never built from a Host header)", async () => {
    const hub = makeHub()
    for (const origin of ["https://evil.example", "http://gora.test", undefined, "not a url", "https://gora.test.evil.example"]) {
      await expect(hub.beginAuth({ pluginId: "juice", server: "juice", redirect: "web", origin })).rejects.toMatchObject({ reason: "bad_origin" })
    }
    expect(mock.log.registrations).toHaveLength(0)
  })

  it("completes a sign-in end to end: code and verifier exchanged, tokens stored encrypted-side, status connected", async () => {
    const hub = makeHub()
    expect(await hub.status("juice", "juice")).toMatchObject({ mode: "oauth", status: "needs-auth" })
    const { begun } = await signIn(hub)
    expect(hub.flowStatus(begun.flowId)).toEqual({ state: "done", error: null })
    expect(await hub.status("juice", "juice")).toMatchObject({ mode: "oauth", status: "connected", last4: null })
    const exchange = mock.log.tokens.find((form) => form.grant_type === "authorization_code")!
    expect(exchange.code_verifier!.length).toBeGreaterThanOrEqual(43)
    expect(exchange.redirect_uri).toBe(`${ORIGIN}/plugin-oauth/callback`)
    expect((await hub.tools("juice", "juice")).map((tool) => tool.name)).toContain("create_generation")
    expect(mock.log.mcp.some((entry) => entry.auth === "token")).toBe(true)
  })

  it("keeps the access token, the refresh token and the registration in separate vault rows, and never in the status", async () => {
    const hub = makeHub()
    await signIn(hub)
    const rows = vault.dump()
    const names = Object.keys(rows).map((row) => row.replace("ext:juice::", ""))
    expect(names).toEqual(expect.arrayContaining(["__access::juice", "__refresh::juice", "__oauth::juice"]))
    const meta = rows["ext:juice::__oauth::juice"]!
    expect(meta).not.toContain(rows["ext:juice::__access::juice"]!)
    expect(meta).not.toContain(rows["ext:juice::__refresh::juice"]!)
    expect(JSON.stringify(await hub.status("juice", "juice"))).not.toContain(rows["ext:juice::__access::juice"]!)
  })

  it("the state works once, expires after ten minutes, and an unknown one is refused", async () => {
    const hub = makeHub()
    const begun = await hub.beginAuth({ pluginId: "juice", server: "juice", redirect: "web", origin: ORIGIN })
    const back = await mock.authorize(begun.authUrl!)
    await expect(hub.completeAuth({ code: back.code, state: "forged-state-forged-state-forged" })).rejects.toMatchObject({ reason: "bad_flow" })
    await hub.completeAuth({ code: back.code, state: back.state })
    await expect(hub.completeAuth({ code: back.code, state: back.state })).rejects.toMatchObject({ reason: "bad_flow" })

    const second = await hub.beginAuth({ pluginId: "juice", server: "juice", redirect: "web", origin: ORIGIN })
    const again = await mock.authorize(second.authUrl!)
    clock += FLOW_TTL_MS + 1000
    await expect(hub.completeAuth({ code: again.code, state: again.state })).rejects.toMatchObject({ reason: "bad_flow" })
    expect(hub.flowStatus(second.flowId).state).toBe("expired")
  })

  it("a wrong code fails the flow and stores nothing", async () => {
    const hub = makeHub()
    const begun = await hub.beginAuth({ pluginId: "juice", server: "juice", redirect: "web", origin: ORIGIN })
    const back = await mock.authorize(begun.authUrl!)
    await expect(hub.completeAuth({ code: "code-wrong", state: back.state })).rejects.toBeInstanceOf(HubError)
    expect(hub.flowStatus(begun.flowId).state).toBe("failed")
    expect(Object.keys(vault.dump()).some((row) => row.includes("__access"))).toBe(false)
  })

  it("the provider refuses a token request with a wrong PKCE verifier (what the mock enforces, the flow above satisfies)", async () => {
    const hub = makeHub()
    const begun = await hub.beginAuth({ pluginId: "juice", server: "juice", redirect: "web", origin: ORIGIN })
    const back = await mock.authorize(begun.authUrl!)
    const response = await fetch(`${mock.base}/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code: back.code, code_verifier: "x".repeat(50), redirect_uri: `${ORIGIN}/plugin-oauth/callback`, client_id: "client-1" }) })
    expect(response.status).toBe(400)
  })

  it("a provider error redirect fails the flow", async () => {
    const hub = makeHub()
    const begun = await hub.beginAuth({ pluginId: "juice", server: "juice", redirect: "web", origin: ORIGIN })
    const state = new URL(begun.authUrl!).searchParams.get("state")!
    hub.failAuth({ state, error: "access_denied" })
    expect(hub.flowStatus(begun.flowId)).toEqual({ state: "failed", error: "access_denied" })
    await expect(hub.completeAuth({ code: "x", state })).rejects.toMatchObject({ reason: "bad_flow" })
  })
})

describe("refresh", () => {
  it("refreshes a token that is about to run out, once for many callers, and rotates the refresh token", async () => {
    mock.setExpiresIn(600)
    const hub = makeHub()
    await signIn(hub)
    const firstRefresh = vault.get("ext:juice", "__refresh::juice")!
    await hub.closeAll()
    clock += 400_000 // 200 s left: under the 5 minute margin
    const before = mock.tokenCalls()
    await Promise.all([hub.tools("juice", "juice"), hub.tools("juice", "juice"), hub.tools("juice", "juice")])
    expect(mock.tokenCalls() - before).toBe(1)
    expect(mock.log.tokens.at(-1)).toMatchObject({ grant_type: "refresh_token", refresh_token: firstRefresh })
    const rotated = vault.get("ext:juice", "__refresh::juice")!
    expect(rotated).not.toBe(firstRefresh)
    const replay = await fetch(`${mock.base}/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: firstRefresh }) })
    expect(replay.status).toBe(400)
    expect(await hub.status("juice", "juice")).toMatchObject({ status: "connected" })
  })

  it("does not refresh a token that has time left", async () => {
    const hub = makeHub()
    await signIn(hub)
    await hub.closeAll()
    const before = mock.tokenCalls()
    await hub.tools("juice", "juice")
    expect(mock.tokenCalls()).toBe(before)
  })

  it("retries a call once after a 401 (the provider dropped the token)", async () => {
    const hub = makeHub()
    await signIn(hub)
    await hub.tools("juice", "juice")
    mock.expireAccessTokens()
    const before = mock.tokenCalls()
    const result = await hub.call("juice", "juice", "get_account", {})
    expect(result.isError).toBe(false)
    expect(mock.tokenCalls() - before).toBe(1)
  })

  it("a refresh the provider refuses leaves the server as «needs sign-in», with nothing thrown at the engines", async () => {
    mock.setExpiresIn(600)
    const hub = makeHub()
    await signIn(hub)
    await hub.closeAll()
    mock.expireAccessTokens()
    // the refresh token is revoked at the provider
    await fetch(`${mock.base}/revoke`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: vault.get("ext:juice", "__refresh::juice")! }) })
    clock += 400_000
    await expect(hub.tools("juice", "juice")).rejects.toMatchObject({ reason: "not_connected" })
    expect(await hub.status("juice", "juice")).toMatchObject({ mode: "oauth", status: "needs-auth" })
  })
})

describe("revoke and disconnect", () => {
  it("asks the provider to revoke the token (RFC 7009), forgets every row and falls back to needs-auth", async () => {
    const hub = makeHub()
    await signIn(hub)
    const refresh = vault.get("ext:juice", "__refresh::juice")!
    expect(await hub.disconnect("juice", "juice")).toEqual({ revoked: true })
    expect(mock.log.revokes).toEqual([expect.objectContaining({ token: refresh, token_type_hint: "refresh_token" })])
    expect(vault.names("ext:juice")).toEqual([])
    expect(await hub.status("juice", "juice")).toMatchObject({ status: "needs-auth" })
    await expect(hub.tools("juice", "juice")).rejects.toMatchObject({ reason: "not_connected" })
  })
})

describe("API key", () => {
  it("accepts a key the server accepts, stores it, shows only the last four, and calls with it", async () => {
    const hub = makeHub()
    expect(await hub.setKey("juice", "juice", ` ${MOCK_KEY} `)).toEqual({ last4: "6789" })
    expect(vault.get("ext:juice", "__bearer::juice")).toBe(MOCK_KEY)
    const status = await hub.status("juice", "juice")
    expect(status).toMatchObject({ mode: "bearer", status: "connected", last4: "6789" })
    expect(JSON.stringify(status)).not.toContain(MOCK_KEY)
    expect((await hub.call("juice", "juice", "get_account", {})).isError).toBe(false)
    expect(mock.log.mcp.filter((entry) => entry.tool === "get_account").every((entry) => entry.auth === "key")).toBe(true)
  })

  it("refuses a key the server rejects and stores nothing; refuses a malformed one without a request", async () => {
    const hub = makeHub()
    await expect(hub.setKey("juice", "juice", "ms_live_wrongkey_00000000")).rejects.toMatchObject({ reason: "not_connected" })
    expect(vault.names("ext:juice")).toEqual([])
    const requests = mock.log.mcp.length
    for (const bad of ["short", "has space in the key 1234", "x".repeat(2001), "tab\tinside_key_123"]) await expect(hub.setKey("juice", "juice", bad)).rejects.toBeInstanceOf(HubError)
    expect(mock.log.mcp.length).toBe(requests)
  })

  it("disconnect forgets the key", async () => {
    const hub = makeHub()
    await hub.setKey("juice", "juice", MOCK_KEY)
    await hub.disconnect("juice", "juice")
    expect(vault.names("ext:juice")).toEqual([])
    expect(await hub.status("juice", "juice")).toMatchObject({ status: "needs-auth" })
  })
})

describe("connections", () => {
  it("a server that needs a sign-in and has none is «needs-auth», not a crash", async () => {
    const hub = makeHub()
    await expect(hub.tools("juice", "juice")).rejects.toMatchObject({ reason: "not_connected" })
    expect(await hub.status("juice", "juice")).toMatchObject({ mode: "oauth", status: "needs-auth", error: null })
    expect(mock.log.registrations).toHaveLength(0)
  })

  it("a server that needs nothing just works", async () => {
    await mock.close()
    mock = await startMock({ auth: "none" })
    const hub = makeHub()
    expect((await hub.tools("juice", "juice")).length).toBeGreaterThan(5)
    expect(await hub.status("juice", "juice")).toMatchObject({ mode: "none", status: "connected" })
  })

  it("opens one connection for concurrent callers", async () => {
    const hub = makeHub()
    await hub.setKey("juice", "juice", MOCK_KEY)
    await hub.closeAll()
    const before = mock.log.mcp.filter((entry) => entry.method === "initialize").length
    await Promise.all([hub.tools("juice", "juice"), hub.tools("juice", "juice"), hub.call("juice", "juice", "get_account", {})])
    expect(mock.log.mcp.filter((entry) => entry.method === "initialize").length - before).toBe(1)
  })

  it("caches the tool list for a minute and cleans what the server says", async () => {
    const hub = makeHub()
    await hub.setKey("juice", "juice", MOCK_KEY)
    const first = await hub.tools("juice", "juice")
    const listed = mock.log.mcp.filter((entry) => entry.method === "tools/list").length
    expect(await hub.tools("juice", "juice")).toBe(first)
    expect(mock.log.mcp.filter((entry) => entry.method === "tools/list").length).toBe(listed)
    clock += 61_000
    await hub.tools("juice", "juice")
    expect(mock.log.mcp.filter((entry) => entry.method === "tools/list").length).toBe(listed + 1)
    expect(first.every((tool) => tool.description.length <= 1500 && tool.inputSchema.type === "object")).toBe(true)
  })

  it("an unknown server is NOT_FOUND-class", async () => {
    await expect(makeHub().tools("nope", "juice")).rejects.toMatchObject({ reason: "no_such_server" })
  })

  it("never connects to a private address when nothing allows it", async () => {
    const hub = makeHub({})
    await expect(hub.setKey("juice", "juice", MOCK_KEY)).rejects.toBeInstanceOf(HubError)
    await expect(hub.beginAuth({ pluginId: "juice", server: "juice", redirect: "loopback" })).rejects.toBeInstanceOf(HubError)
    expect(mock.log.mcp).toHaveLength(0)
    expect(mock.log.registrations).toHaveLength(0)
  })
})
