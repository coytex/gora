import { afterEach, describe, expect, it } from "vitest"
import { LOOPBACK_REDIRECT, PluginHub } from "../hub"
import { LOOPBACK_PORT, startLoopbackCallback, type Loopback } from "../loopback"
import { memoryVault } from "../vault"
import { startMock, type Mock } from "./mock-servers"

let listener: Loopback | null = null
let mock: Mock | null = null
afterEach(async () => { await listener?.close(); listener = null; await mock?.close(); mock = null })

describe("the desktop's loopback callback", () => {
  it("is not closed by a stray request with an unknown state: the real redirect still finds it", async () => {
    const seen: string[] = []
    listener = await startLoopbackCallback({ port: 0, onCode: async (input) => { if (input.state !== "real".padEnd(30, "r")) throw new Error("unknown state"); seen.push(input.code) }, onError: () => undefined })
    const base = `http://127.0.0.1:${listener.port}`
    expect((await fetch(`${base}/callback`)).status).toBe(400)
    expect((await fetch(`${base}/callback?code=x&state=${"z".repeat(30)}`)).status).toBe(400)
    expect((await fetch(`${base}/callback?error=access_denied&state=${"z".repeat(30)}`)).status).toBe(400)
    expect((await fetch(`${base}/callback?code=good&state=${"real".padEnd(30, "r")}`)).status).toBe(200)
    expect(seen).toEqual(["good"])
  })
  it("uses the documented address and port", () => {
    expect(LOOPBACK_REDIRECT).toBe(`http://127.0.0.1:${LOOPBACK_PORT}/callback`)
  })
  it("hands the code and state over once, shows the static page, and closes", async () => {
    const seen: Array<{ code: string; state: string }> = []
    listener = await startLoopbackCallback({ port: 0, onCode: async (input) => { seen.push(input) } })
    const base = `http://127.0.0.1:${listener.port}`
    const response = await fetch(`${base}/callback?code=abc&state=${"s".repeat(30)}&x=%3Cb%3E`)
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).not.toContain("abc")
    expect(html).not.toContain("%3Cb%3E")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(seen).toEqual([{ code: "abc", state: "s".repeat(30) }])
    await expect(fetch(`${base}/callback?code=abc&state=${"s".repeat(30)}`, { signal: AbortSignal.timeout(1500) })).rejects.toBeTruthy()
  })
  it("answers only GET /callback; other paths and methods are 404 and keep it open", async () => {
    listener = await startLoopbackCallback({ port: 0, onCode: async () => undefined })
    const base = `http://127.0.0.1:${listener.port}`
    expect((await fetch(`${base}/other`)).status).toBe(404)
    expect((await fetch(`${base}/callback`, { method: "POST", body: "x" })).status).toBe(404)
    expect((await fetch(`${base}/callback?code=a`)).status).toBe(400)
    expect((await fetch(`${base}/callback?state=${"s".repeat(30)}`)).status).toBe(400)
  })
  it("reports a provider error and a failed exchange without leaking why", async () => {
    const errors: string[] = []
    listener = await startLoopbackCallback({ port: 0, onCode: async () => { throw new Error("secret detail") }, onError: (input) => errors.push(input.error) })
    const base = `http://127.0.0.1:${listener.port}`
    const failed = await fetch(`${base}/callback?code=abc&state=${"s".repeat(30)}`)
    expect(failed.status).toBe(400)
    expect(await failed.text()).not.toContain("secret detail")
    const second = await startLoopbackCallback({ port: 0, onCode: async () => undefined, onError: (input) => errors.push(input.error) })
    expect((await fetch(`http://127.0.0.1:${second.port}/callback?error=access_denied&state=${"s".repeat(30)}`)).status).toBe(400)
    expect(errors).toEqual(["the provider refused"])
    await second.close()
  })
  it("listens on the loopback interface only", async () => {
    listener = await startLoopbackCallback({ port: 0, onCode: async () => undefined })
    const { networkInterfaces } = await import("node:os")
    const others = Object.values(networkInterfaces()).flat().filter((entry) => entry && !entry.internal && entry.family === "IPv4").map((entry) => entry!.address)
    for (const address of others.slice(0, 1)) await expect(fetch(`http://${address}:${listener.port}/callback`, { signal: AbortSignal.timeout(1000) })).rejects.toBeTruthy()
    expect((await fetch(`http://127.0.0.1:${listener.port}/other`)).status).toBe(404)
  })
  it("closes itself after its time", async () => {
    listener = await startLoopbackCallback({ port: 0, onCode: async () => undefined, ttlMs: 50 })
    await new Promise((resolve) => setTimeout(resolve, 700))
    await expect(fetch(`http://127.0.0.1:${listener.port}/callback`, { signal: AbortSignal.timeout(1000) })).rejects.toBeTruthy()
  })
  it("a full sign-in through it: the hub's code exchange runs from the callback", async () => {
    mock = await startMock()
    const vault = memoryVault()
    const hub = new PluginHub({ vault, net: { allowPrivate: true }, connectTimeoutMs: 4000, findServer: async (pluginId, server) => ({ pluginId, server, url: mock!.url }) })
    listener = await startLoopbackCallback({ port: 0, onCode: (input) => hub.completeAuth(input), onError: (input) => hub.failAuth(input) })
    const begun = await hub.beginAuth({ pluginId: "juice", server: "juice", redirect: "loopback" })
    const back = await mock.authorize(begun.authUrl!)
    // the mock sent the browser to the fixed loopback address; this test's listener is on another port: replay the same query there
    const query = new URL(back.redirect).search
    expect((await fetch(`http://127.0.0.1:${listener.port}/callback${query}`)).status).toBe(200)
    expect(hub.flowStatus(begun.flowId).state).toBe("done")
    expect(await hub.status("juice", "juice")).toMatchObject({ status: "connected" })
  })
})
