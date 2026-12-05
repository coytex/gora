import { describe, expect, it } from "vitest"
import { createWebTarget } from "./target"
import type { WebLogin } from "./session"

const login: WebLogin = { token: "tok", deviceId: "d", serverId: "s", profileId: "p", protocolVersion: 1 }

describe("web target", () => {
  it("is a server target of the logged-in profile, so the renderer's profile key is serverId/profileId", () => {
    const status = createWebTarget({ login, baseUrl: "http://x", fetchImpl: (async () => new Response("{}")) as never }).getStatus()
    expect(status).toMatchObject({ kind: "server", serverId: "s", profileId: "p", deviceId: "d", status: "connecting", tunnel: null, restartRequired: false })
  })

  it("probes runtime.whoami with the token and follows the answer", async () => {
    const seen: Array<{ url: string; auth: string | null }> = []
    let answer = 200
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen.push({ url, auth: new Headers(init.headers).get("authorization") })
      if (answer === 0) throw new TypeError("Failed to fetch")
      return new Response("{}", { status: answer })
    }) as never
    const target = createWebTarget({ login, baseUrl: "http://x", fetchImpl })
    const states: string[] = []
    target.subscribe((status) => states.push(status.status))
    await target.probe()
    answer = 0
    await target.probe()
    answer = 401
    await target.probe()
    answer = 426
    await target.probe()
    answer = 200
    await target.probe()
    expect(seen[0]).toEqual({ url: "http://x/trpc/runtime.whoami", auth: "Bearer tok" })
    expect(states).toEqual(["connected", "offline", "unauthenticated", "version-mismatch", "connected"])
  })

  it("does not publish the same state twice", () => {
    const target = createWebTarget({ login, baseUrl: "http://x", fetchImpl: (async () => new Response("{}")) as never })
    let count = 0
    target.subscribe(() => (count += 1))
    target.report("connected")
    target.report("connected")
    target.report("offline", "x")
    target.report("offline", "x")
    expect(count).toBe(2)
  })

  it("hands a rejected session to onRevoked instead of publishing the desktop dialog", async () => {
    let revoked = 0
    const target = createWebTarget({ login, baseUrl: "http://x", fetchImpl: (async () => new Response("{}", { status: 401 })) as never, onRevoked: () => (revoked += 1) > 0 })
    const states: string[] = []
    target.subscribe((status) => states.push(status.status))
    await target.probe()
    expect(revoked).toBe(1)
    expect(states).toEqual([])
  })

  it("publishes unauthenticated when onRevoked declines (the reload guard)", async () => {
    const target = createWebTarget({ login, baseUrl: "http://x", fetchImpl: (async () => new Response("{}", { status: 401 })) as never, onRevoked: () => false })
    const states: string[] = []
    target.subscribe((status) => states.push(status.status))
    await target.probe()
    expect(states).toEqual(["unauthenticated"])
  })
})
