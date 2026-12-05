import { createHash } from "node:crypto"
import { readFileSync, mkdtempSync, rmSync, writeFileSync, symlinkSync, utimesSync } from "node:fs"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type Database from "better-sqlite3"
import { router } from "../../main/lib/trpc"
import { createNodeEventSink } from "../../main/runtime/node/events"
import { generateReleaseKey } from "../../main/lib/updates/signing"
import { publishRelease } from "../../main/lib/updates/store"
import { SERVER_PROTOCOL_VERSION, type ServerHealth } from "../../shared/server-protocol"
import { DeviceRegistry } from "../auth"
import { createServerHttp, PROTOCOL_VERSION_HEADER, type ServerHttp } from "../http"
import { createRuntimeRouter } from "../runtime-router"
import { createUpdatesHandler } from "../updates-http"

const body = Buffer.from("PK-fake-desktop-build-0123456789abcdef")
const sha = createHash("sha256").update(body).digest("hex")
const MIGRATIONS = ["0038_api_devices.sql", "0057_device_roles.sql"].map((f) => readFileSync(join(process.cwd(), "drizzle", f), "utf8")).join("\n") + "\nALTER TABLE api_devices ADD member_id text;"

describe("/updates", () => {
  let dir: string, publicKey: string, sqlite: Database.Database, http: ServerHttp, base: string, direct: Server, directBase: string
  const tokens = { owner: "", viewer: "", none: "" }
  const path = "/updates/desktop-mac-arm64/stable/0.0.115-1"

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "gora-updhttp-"))
    const root = join(dir, "releases")
    const key = generateReleaseKey(join(dir, "k"))
    publicKey = key.publicKey
    writeFileSync(join(dir, "Gora.tar.zst"), body)
    const common = { root, product: "desktop-mac-arm64", channel: "stable", minServerVersion: "0.0.114", notes: { ru: "", en: "" }, privateKeyPem: readFileSync(key.privatePath, "utf8") }
    await publishRelease({ ...common, version: "0.0.115", build: 1, artifactPath: join(dir, "Gora.tar.zst") } as never)
    writeFileSync(join(dir, "secret"), "nope")
    symlinkSync(join(dir, "secret"), join(root, "desktop-mac-arm64", "stable", "0.0.115-1", "link"))
    const Sqlite = (await import("better-sqlite3")).default
    sqlite = new Sqlite(":memory:")
    sqlite.exec(MIGRATIONS)
    const registry = new DeviceRegistry({ sqlite })
    tokens.owner = registry.create({ label: "Mac", platform: "darwin" }).token
    tokens.viewer = registry.create({ label: "Tab", platform: "ios", role: { preset: "viewer" } }).token
    const none = { areas: { chats: "none", projects: "none", terminal: "none", files: "none", hub: "none", settings: "none", devices: "none", mac: "none", vault: "none" }, fileScope: "projects" }
    tokens.none = registry.create({ label: "Phone", platform: "android", role: { preset: "custom", permissions: none as never } }).token
    const health = (): ServerHealth => ({ serverId: "s", profileId: "p", protocolVersion: SERVER_PROTOCOL_VERSION, leaseEpoch: 1 })
    const handler = createUpdatesHandler({ root, log: () => {}, publicKeys: [key.publicKey] })
    http = createServerHttp({ router: router({ runtime: createRuntimeRouter({ registry, health, events: createNodeEventSink() }) }), registry, health, bootstrap: async (_q, r) => void r.end(), updates: handler, log: () => {} })
    await new Promise<void>((r) => http.server.listen(0, "127.0.0.1", r))
    base = `http://127.0.0.1:${(http.server.address() as AddressInfo).port}`
    direct = createServer((req, res) => void handler(req, res, new URL(req.url!, "http://x").pathname))
    await new Promise<void>((r) => direct.listen(0, "127.0.0.1", r))
    directBase = `http://127.0.0.1:${(direct.address() as AddressInfo).port}`
  })
  afterAll(async () => { await http.close(); await new Promise((r) => direct.close(r)); sqlite.close(); rmSync(dir, { recursive: true, force: true }) })

  const get = (p: string, token: string | null, init: RequestInit = {}) =>
    fetch(`${base}${p}`, { ...init, headers: { [PROTOCOL_VERSION_HEADER]: String(SERVER_PROTOCOL_VERSION), ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) } })

  it("needs a device token; every role, even one with no areas, may read", async () => {
    expect((await get(`${path}/Gora.tar.zst`, null)).status).toBe(401)
    expect((await get(`${path}/Gora.tar.zst`, "gdt_bogus")).status).toBe(401)
    for (const t of [tokens.owner, tokens.viewer, tokens.none]) expect((await get(`${path}/Gora.tar.zst`, t)).status).toBe(200)
  })
  it("refuses writes", async () => {
    expect((await get(`${path}/Gora.tar.zst`, tokens.none, { method: "POST" })).status).toBe(405)
    expect((await fetch(`${directBase}${path}/Gora.tar.zst`, { method: "PUT" })).status).toBe(405)
  })
  it("serves bytes with ETag, Range, 304 and 416 (resumable)", async () => {
    const whole = await get(`${path}/Gora.tar.zst`, tokens.owner)
    expect(whole.headers.get("etag")).toBe(`"${sha}"`)
    expect(Buffer.from(await whole.arrayBuffer()).equals(body)).toBe(true)
    const part = await get(`${path}/Gora.tar.zst`, tokens.owner, { headers: { Range: "bytes=10-" } })
    expect(part.status).toBe(206)
    expect(Buffer.from(await part.arrayBuffer()).equals(body.subarray(10))).toBe(true)
    expect(part.headers.get("content-range")).toBe(`bytes 10-${body.length - 1}/${body.length}`)
    expect((await get(`${path}/Gora.tar.zst`, tokens.owner, { headers: { "If-None-Match": `"${sha}"` } })).status).toBe(304)
    expect((await get(`${path}/Gora.tar.zst`, tokens.owner, { headers: { Range: "bytes=9999-" } })).status).toBe(416)
    expect((await get(`${path}/Gora.tar.zst`, tokens.owner, { method: "HEAD" })).headers.get("content-length")).toBe(String(body.length))
  })
  it("serves the manifest, signature and SHA256 but nothing else", async () => {
    expect(JSON.parse(await (await get(`${path}/manifest.json`, tokens.owner)).text()).version).toBe("0.0.115")
    expect((await (await get(`${path}/manifest.sig`, tokens.owner)).text()).trim()).toHaveLength(88)
    expect(await (await get(`${path}/SHA256`, tokens.owner)).text()).toBe(`${sha}  Gora.tar.zst\n`)
    for (const p of [`${path}/link`, `${path}/..%2Fsecret`, `${path}/../secret`, `/updates/desktop-mac-arm64/stable/0.0.999-1/Gora.tar.zst`, `/updates/desktop-mac-arm64/stable/0.0.115-2/Gora.tar.zst`, `/updates/desktop-mac-arm64/stable/0.0.115/Gora.tar.zst`, `/updates/ios/stable/0.0.115-1/x`, `/updates/desktop-mac-arm64/stable/0.0.115-1`, `/updates/desktop-mac-arm64/stable/0.0.115-1/a/b`, "/updates", "/updates/.staging/x"]) {
      expect((await get(p, tokens.owner)).status, p).toBe(404)
    }
  })
  it("serves nothing without a verifiable signature, and a key planted in the writable store is not trusted", async () => {
    const serve = async (publicKeys: string[], expected: number) => {
      const handler = createUpdatesHandler({ root: join(dir, "releases"), log: () => {}, publicKeys })
      const other = createServer((req, res) => void handler(req, res, new URL(req.url!, "http://x").pathname))
      await new Promise<void>((r) => other.listen(0, "127.0.0.1", r))
      const u = `http://127.0.0.1:${(other.address() as AddressInfo).port}${path}/Gora.tar.zst`
      expect((await fetch(u)).status).toBe(expected)
      await new Promise((r) => other.close(r))
    }
    await serve([Buffer.alloc(32, 7).toString("base64")], 404)
    // An agent replaces <store>/release.pub with its own key: the server still trusts only the pinned/env keys.
    writeFileSync(join(dir, "releases", "release.pub"), `${Buffer.alloc(32, 7).toString("base64")}\n`)
    await serve([publicKey], 200)
    await serve([Buffer.alloc(32, 7).toString("base64")], 404)
  })
})

describe("/updates serves only bytes that match the signed manifest", () => {
  let dir: string, server: Server, base: string, artifactPath: string
  const bytes = Buffer.from("genuine-desktop-build-0123456789")
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "gora-updhttp-tamper-"))
    const root = join(dir, "releases")
    const key = generateReleaseKey(join(dir, "k"))
    writeFileSync(join(dir, "Gora.tar.zst"), bytes)
    const stored = await publishRelease({ root, product: "desktop-mac-arm64", channel: "stable", version: "0.0.115", build: 1, minServerVersion: "0.0.114", notes: { ru: "", en: "" }, privateKeyPem: readFileSync(key.privatePath, "utf8"), artifactPath: join(dir, "Gora.tar.zst") } as never)
    artifactPath = join(stored.dir, "Gora.tar.zst")
    const handler = createUpdatesHandler({ root, log: () => {}, publicKeys: [key.publicKey] })
    server = createServer((req, res) => void handler(req, res, new URL(req.url!, "http://x").pathname))
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(async () => { await new Promise((r) => server.close(r)); rmSync(dir, { recursive: true, force: true }) })
  const url = () => `${base}/updates/desktop-mac-arm64/stable/0.0.115-1/Gora.tar.zst`

  it("refuses an artifact overwritten with same-length bytes, and serves it again once the real bytes are back", async () => {
    const ok = await fetch(url())
    expect(ok.status).toBe(200)
    expect(Buffer.from(await ok.arrayBuffer()).equals(bytes)).toBe(true)
    // same length, different content, different mtime (a process of the server's own user can do this)
    const evil = Buffer.alloc(bytes.length, 0x58)
    writeFileSync(artifactPath, evil)
    utimesSync(artifactPath, new Date(Date.now() + 5000), new Date(Date.now() + 5000))
    expect((await fetch(url())).status).toBe(404)
    expect((await fetch(url(), { method: "HEAD" })).status).toBe(404)
    writeFileSync(artifactPath, bytes)
    utimesSync(artifactPath, new Date(Date.now() + 10_000), new Date(Date.now() + 10_000))
    const back = await fetch(url())
    expect(back.status).toBe(200)
    expect(back.headers.get("x-content-sha256")).toBe(sha256Of(bytes))
  })
  it("hashes a file once while it stays unchanged", async () => {
    const first = await fetch(url(), { headers: { range: "bytes=0-3" } })
    expect(first.status).toBe(206)
    const second = await fetch(url(), { headers: { range: "bytes=4-7" } })
    expect(Buffer.from(await second.arrayBuffer()).toString()).toBe(bytes.subarray(4, 8).toString())
  })
})
function sha256Of(b: Buffer): string { return createHash("sha256").update(b).digest("hex") }
