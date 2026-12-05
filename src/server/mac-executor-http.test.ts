import { afterEach, describe, expect, it, vi } from "vitest"
import { createServer, type Server } from "node:http"
import { createExecutorPairingsHandler } from "./mac-executor-http"

const servers: Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.closeAllConnections()
    server.close(() => resolve())
  })))
})
async function fixture(available = true) {
  const pairDevice = vi.fn(async () => ({ pairingId: "pair-test", fingerprint: "public-fingerprint" }))
  const handler = createExecutorPairingsHandler({
    getEndpoint: () => available ? { pairDevice } as any : undefined,
    registry: { authenticate: token => token === "valid-token" ? { id: "owner-device" } as any : null },
  })
  const server = createServer((req, res) => { void handler(req, res, new URL(req.url!, "http://localhost").pathname) })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const address = server.address() as { port: number }
  const url = `http://127.0.0.1:${address.port}/executor/pairings`
  const headers = { authorization: "Bearer valid-token", "content-type": "application/json" }
  return { pairDevice, url, headers }
}
describe("authenticated executor pairing HTTP composition", () => {
  it("checks authentication before parsing the pairing body", async () => {
    const f = await fixture()
    const response = await fetch(f.url, { method: "POST", body: "not-json" })
    expect(response.status).toBe(401)
    expect(f.pairDevice).not.toHaveBeenCalled()
  })
  it("forwards only authenticated bounded JSON to the endpoint", async () => {
    const f = await fixture(), body = { deviceId: "device", profileId: "profile" }
    const response = await fetch(f.url, { method: "POST", headers: f.headers, body: JSON.stringify(body) })
    expect(response.status).toBe(200)
    expect(f.pairDevice).toHaveBeenCalledExactlyOnceWith("valid-token", body)
    expect(response.headers.get("cache-control")).toBe("no-store")
  })
  it("refuses browser origins and credentials in query strings", async () => {
    const f = await fixture()
    for (const [url, headers] of [[f.url, { ...f.headers, origin: "http://localhost" }], [f.url + "?token=bad", f.headers]] as const) {
      const response = await fetch(url, { method: "POST", headers, body: "{}" })
      expect(response.status).toBe(400)
    }
    expect(f.pairDevice).not.toHaveBeenCalled()
  })
  it("does not parse oversized, invalid JSON, wrong method or media type", async () => {
    const f = await fixture()
    const cases = [
      { method: "POST", headers: f.headers, body: "x".repeat(8193), status: 413 },
      { method: "POST", headers: f.headers, body: "{", status: 400 },
      { method: "POST", headers: { authorization: f.headers.authorization }, body: "{}", status: 415 },
      { method: "GET", headers: f.headers, status: 405 },
    ]
    for (const { status, ...options } of cases) expect((await fetch(f.url, options)).status).toBe(status)
    expect(f.pairDevice).not.toHaveBeenCalled()
  })
  it("redacts endpoint failures and refuses unavailable endpoints", async () => {
    const f = await fixture()
    f.pairDevice.mockRejectedValueOnce(new Error("secret-token-and-key"))
    const failed = await fetch(f.url, { method: "POST", headers: f.headers, body: "{}" })
    expect(failed.status).toBe(400)
    expect(await failed.text()).not.toContain("secret")
    const unavailable = await fixture(false)
    expect((await fetch(unavailable.url, { method: "POST", headers: unavailable.headers, body: "{}" })).status).toBe(503)
  })
})
