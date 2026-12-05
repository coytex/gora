import { describe, expect, it } from "vitest"
import { LoginError, authHeaders, loginWithToken, parseLogin, redeemBootstrapCode } from "./session"

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

describe("web session", () => {
  it("redeems the bootstrap code as a web device", async () => {
    let sent: { url: string; body: Record<string, string> } | undefined
    const fetchImpl = (async (url: string, init: RequestInit) => {
      sent = { url, body: JSON.parse(String(init.body)) }
      return json({ deviceId: "d", token: "secret", serverId: "s", profileId: "p", protocolVersion: 1 }, 201)
    }) as never
    const login = await redeemBootstrapCode(" code ", "Браузер", fetchImpl)
    expect(sent).toEqual({ url: "/bootstrap", body: { code: "code", deviceLabel: "Браузер", platform: "web" } })
    expect(login).toMatchObject({ token: "secret", serverId: "s", profileId: "p" })
  })

  it("tells a wrong code from a locked endpoint", async () => {
    await expect(redeemBootstrapCode("x", "l", (async () => json({}, 401)) as never)).rejects.toMatchObject({ kind: "invalid-code" })
    await expect(redeemBootstrapCode("x", "l", (async () => json({}, 429)) as never)).rejects.toMatchObject({ kind: "locked" })
    await expect(redeemBootstrapCode("x", "l", (async () => { throw new TypeError("fail") }) as never)).rejects.toBeInstanceOf(LoginError)
  })

  it("verifies a pasted token with runtime.whoami and takes the ids from /health", async () => {
    const fetchImpl = (async (url: string) =>
      url.endsWith("/health") ? json({ serverId: "s", profileId: "p", protocolVersion: 1 }) : json({ result: { data: { json: { deviceId: "d7" } } } })) as never
    expect(await loginWithToken(" tok ", fetchImpl)).toEqual({ token: "tok", deviceId: "d7", serverId: "s", profileId: "p", protocolVersion: 1 })
    const rejecting = (async (url: string) => (url.endsWith("/health") ? json({ serverId: "s", profileId: "p" }) : json({}, 401))) as never
    await expect(loginWithToken("bad", rejecting)).rejects.toMatchObject({ kind: "rejected" })
  })

  it("parses a stored login defensively and builds the auth headers", () => {
    expect(parseLogin("{not json")).toBeNull()
    expect(parseLogin(JSON.stringify({ token: "t" }))).toBeNull()
    const login = parseLogin(JSON.stringify({ token: "t", serverId: "s", profileId: "p" }))!
    expect(authHeaders(login)).toEqual({ "x-gora-protocol-version": "1", authorization: "Bearer t" })
    expect(authHeaders(null)).toEqual({ "x-gora-protocol-version": "1" })
  })
})
