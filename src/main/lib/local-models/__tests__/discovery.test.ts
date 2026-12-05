import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, describe, expect, it } from "vitest"
import { addressOf, discoverLocalModels, httpProbe, managedAddresses, ProbeCache, type Probe } from "../discovery"

const row = (id: string, baseUrl: string, models: string[] = [], enabled = true) => ({ id, name: id, baseUrl, models, enabled })
let server: Server | null = null
afterEach(() => { server?.close(); server = null })
const listen = (handler: Parameters<typeof createServer>[1]) => new Promise<string>((resolve) => {
  server = createServer(handler).listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/v1`))
})

describe("local model discovery", () => {
  it("normalises host:port", () => {
    expect(addressOf("http://Qwen:8080/v1")).toBe("qwen:8080")
    expect(addressOf("http://localhost/v1")).toBe("local:80")
    expect(addressOf("nope")).toBeNull()
  })

  it("probes only local connections the registry does not own", async () => {
    const asked: string[] = []
    const probe: Probe = async (url) => { asked.push(url); return { ok: true, modelIds: ["m"] } }
    const all = [row("a", "http://qwen:8080/v1"), row("managed", "http://172.21.0.1:20999/v1"), row("cloud", "https://api.openai.com/v1")]
    const found = await discoverLocalModels(all, new Set(["managed"]), { probe })
    expect(asked).toEqual(["http://qwen:8080/v1"])
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ id: "a", origin: "connection", controllable: false, status: "running", modelIds: ["m"] })
  })

  it("dedupes connections that share host:port and skips managed addresses", async () => {
    const probe: Probe = async () => ({ ok: true, modelIds: [] })
    const all = [row("a", "http://qwen:8080/v1", ["x"]), row("b", "http://QWEN:8080/v1/", ["y"], false), row("c", "http://172.21.0.1:20999/v1")]
    const found = await discoverLocalModels(all, new Set(), { probe, skipAddresses: new Set(["172.21.0.1:20999"]) })
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ connectionIds: ["a", "b"], modelIds: ["x", "y"], enabled: true })
  })

  it("marks a server that fails as unreachable with the reason and keeps saved ids", async () => {
    const probe: Probe = async () => ({ ok: false, reason: "down" })
    const [dead] = await discoverLocalModels([row("a", "http://qwen:8080/v1", ["saved"])], new Set(), { probe })
    expect(dead).toMatchObject({ status: "unreachable", reason: "down", modelIds: ["saved"] })
  })

  it("a probe that throws does not break the list", async () => {
    const probe: Probe = async () => { throw new Error("boom") }
    const [dead] = await discoverLocalModels([row("a", "http://qwen:8080/v1")], new Set(), { probe })
    expect(dead.status).toBe("unreachable")
    expect(dead.reason).toBeTruthy()
  })

  it("reads model ids from a live OpenAI-compatible server", async () => {
    const base = await listen((req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ data: [{ id: "qwen" }, { id: "other" }] })) })
    expect(await httpProbe(base, 1500)).toEqual({ ok: true, modelIds: ["qwen", "other"] })
  })

  it("an error status is not responding; a 401 still counts as a server that is there", async () => {
    const base = await listen((req, res) => { res.statusCode = 500; res.end("x") })
    expect(await httpProbe(base, 1500)).toMatchObject({ ok: false })
    server?.close()
    const auth = await listen((req, res) => { res.statusCode = 401; res.setHeader("content-type", "application/json"); res.end('{"error":{"message":"key"}}') })
    expect(await httpProbe(auth, 1500)).toEqual({ ok: true, modelIds: [] })
    server?.close()
    const plain401 = await listen((req, res) => { res.statusCode = 401; res.end("<html>login</html>") })
    expect(await httpProbe(plain401, 1500)).toMatchObject({ ok: false })
  })

  it("gives up on a server that never answers within the timeout", async () => {
    const base = await listen(() => { /* never responds */ })
    const started = Date.now()
    const result = await httpProbe(base, 150)
    expect(result.ok).toBe(false)
    expect(Date.now() - started).toBeLessThan(1500)
  })

  it("a refused connection is unreachable", async () => {
    expect(await httpProbe("http://127.0.0.1:1/v1", 1500)).toMatchObject({ ok: false })
  })

  it("an HTML page or a JSON body without data is not a model server", async () => {
    const html = await listen((req, res) => { res.end("<html>hello</html>") })
    expect(await httpProbe(html, 1500)).toMatchObject({ ok: false })
    server?.close()
    const noData = await listen((req, res) => { res.end('{"ok":true}') })
    expect(await httpProbe(noData, 1500)).toMatchObject({ ok: false })
  })

  it("does not follow redirects", async () => {
    let hits = 0
    const other = createServer((req, res) => { hits += 1; res.end('{"data":[{"id":"x"}]}') })
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve))
    const target = `http://127.0.0.1:${(other.address() as AddressInfo).port}/models`
    const base = await listen((req, res) => { res.statusCode = 302; res.setHeader("location", target); res.end() })
    expect(await httpProbe(base, 1500)).toMatchObject({ ok: false })
    other.close()
    expect(hits).toBe(0)
  })

  it("loopback aliases and the docker host are one address; a managed port blocks its aliases", async () => {
    expect(addressOf("http://127.0.0.1:18080/v1")).toBe(addressOf("http://localhost:18080/v1"))
    expect(addressOf("http://host.docker.internal:18080/v1")).toBe(addressOf("http://[::1]:18080/v1"))
    const probe: Probe = async () => ({ ok: true, modelIds: [] })
    const found = await discoverLocalModels(
      [row("a", "http://localhost:18080/v1"), row("b", "http://127.0.0.1:18080/v1"), row("c", "http://host.docker.internal:20999/v1")],
      new Set(),
      { probe, skipAddresses: managedAddresses(["http://172.21.0.1:20999/v1"]) },
    )
    expect(found).toHaveLength(1)
    expect(found[0]!.connectionIds).toEqual(["a", "b"])
  })

  it("the cache probes once per TTL, shares in-flight probes and serves stale answers while refreshing", async () => {
    let now = 0
    let calls = 0
    let release: (() => void) | null = null
    const slow: Probe = () => { calls += 1; return new Promise((resolve) => { release = () => resolve({ ok: true, modelIds: [String(calls)] }) }) }
    const cache = new ProbeCache(1000, () => now)
    const all = [row("a", "http://qwen:8080/v1")]
    const first = Promise.all([discoverLocalModels(all, new Set(), { probe: slow, cache }), discoverLocalModels(all, new Set(), { probe: slow, cache })])
    expect(calls).toBe(1)
    release!()
    const [r1] = await first
    expect(r1[0]!.modelIds).toEqual(["1"])
    now = 500
    await discoverLocalModels(all, new Set(), { probe: slow, cache })
    expect(calls).toBe(1)
    now = 2000
    const stale = await discoverLocalModels(all, new Set(), { probe: slow, cache })
    expect(stale[0]!.modelIds).toEqual(["1"])
    expect(calls).toBe(2)
    release!()
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const refreshed = await discoverLocalModels(all, new Set(), { probe: slow, cache })
    expect(refreshed[0]!.modelIds).toEqual(["2"])
    expect(calls).toBe(2)
  })
})
