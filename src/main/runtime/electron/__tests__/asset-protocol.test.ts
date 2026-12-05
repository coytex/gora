/**
 * `gora-asset://` protocol handler (server-runtime slice S15): the local
 * target streams confined files with Range support; the server target
 * forwards `GET /assets/:id` through an injected authenticated fetch (the
 * handler itself never sees or sets the token) and passes 206/Content-Range/
 * ETag through. Plain vitest with a mocked `electron` module.
 */
import { createHash } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const electronMock = vi.hoisted(() => ({
  protocol: {
    registerSchemesAsPrivileged: vi.fn(),
    handle: vi.fn(),
    isProtocolHandled: vi.fn(() => false),
    unhandle: vi.fn(),
  },
}))
vi.mock("electron", () => electronMock)

import { AssetStore, createMemoryAssetRepository } from "../../../lib/assets/service"
import { createAssetProtocolHandler, installAssetProtocol, registerAssetSchemePrivileges } from "../asset-protocol"

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")
const data = Buffer.from("0123456789abcdef")

let root: string
let store: AssetStore
let assetId: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gora-asset-protocol-"))
  store = new AssetStore({
    roots: () => ({ assets: join(root, "data", "assets"), staging: join(root, "staging") }),
    repo: createMemoryAssetRepository(),
  })
  assetId = store.createFromBufferSync({ kind: "diary-attachment", ownerType: "diary-entry", ownerId: "e1", name: "clip.mp4", data }).id
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  vi.clearAllMocks()
})

describe("local target", () => {
  const handler = () => createAssetProtocolHandler({ resolveLocal: (id) => store.resolveFile(id), fetchFromServer: null, log: () => {} })

  it("streams the confined file with Range support, ETag and a private immutable cache policy", async () => {
    const full = await handler()(new Request(`gora-asset://${assetId}`))
    expect(full.status).toBe(200)
    expect(full.headers.get("content-type")).toBe("video/mp4")
    expect(full.headers.get("content-length")).toBe("16")
    expect(full.headers.get("accept-ranges")).toBe("bytes")
    expect(full.headers.get("etag")).toBe(`"${sha(data)}"`)
    expect(full.headers.get("cache-control")).toBe("private, immutable, max-age=31536000")
    expect(Buffer.from(await full.arrayBuffer())).toEqual(data)

    const partial = await handler()(new Request(`gora-asset://${assetId}`, { headers: { range: "bytes=2-5" } }))
    expect(partial.status).toBe(206)
    expect(partial.headers.get("content-range")).toBe("bytes 2-5/16")
    expect(partial.headers.get("content-length")).toBe("4")
    expect(Buffer.from(await partial.arrayBuffer())).toEqual(data.subarray(2, 6))

    const head = await handler()(new Request(`gora-asset://${assetId}/`, { method: "HEAD" }))
    expect(head.status).toBe(200)
    expect(head.body).toBeNull()

    const unsatisfiable = await handler()(new Request(`gora-asset://${assetId}`, { headers: { range: "bytes=16-" } }))
    expect(unsatisfiable.status).toBe(416)
    expect(unsatisfiable.headers.get("content-range")).toBe("bytes */16")

    const cached = await handler()(new Request(`gora-asset://${assetId}`, { headers: { "if-none-match": `"${sha(data)}"` } }))
    expect(cached.status).toBe(304)
  })

  it("answers 404 for unknown ids, 400 for malformed URLs and 405 for other methods", async () => {
    expect((await handler()(new Request("gora-asset://unknownid000000"))).status).toBe(404)
    expect((await handler()(new Request("gora-asset://in.valid.id"))).status).toBe(400)
    expect((await handler()(new Request(`gora-asset://${assetId}`, { method: "POST" }))).status).toBe(405)
    // A tampered row never escapes the assets root.
    const tamperedStore = new AssetStore({ roots: store.roots.bind(store), repo: createMemoryAssetRepository() })
    const record = tamperedStore.createFromBufferSync({ kind: "diary-attachment", name: "x.bin", data })
    ;(tamperedStore as unknown as { repo: ReturnType<typeof createMemoryAssetRepository> }).repo.rows.get(record.id)!.relativePath =
      "../../../../etc/passwd"
    const tampered = createAssetProtocolHandler({ resolveLocal: (id) => tamperedStore.resolveFile(id), fetchFromServer: null, log: () => {} })
    expect((await tampered(new Request(`gora-asset://${record.id}`))).status).toBe(404)
  })
})

describe("server target", () => {
  it("forwards GET /assets/:id with Range through the authenticated fetch and passes 206/Content-Range/ETag back", async () => {
    const calls: Array<{ path: string; init: { method: string; headers: Record<string, string> } }> = []
    const fetchFromServer = vi.fn(async (path: string, init: { method: string; headers: Record<string, string> }) => {
      calls.push({ path, init })
      return new Response(data.subarray(2, 6), {
        status: 206,
        headers: {
          "content-type": "video/mp4",
          "content-range": "bytes 2-5/16",
          "content-length": "4",
          "accept-ranges": "bytes",
          etag: '"server-etag"',
          "cache-control": "private, immutable, max-age=31536000",
          "www-authenticate": "Bearer",
          "x-internal": "nope",
        },
      })
    })
    const handler = createAssetProtocolHandler({ resolveLocal: () => null, fetchFromServer, log: () => {} })
    const response = await handler(new Request(`gora-asset://${assetId}`, { headers: { range: "bytes=2-5", "if-none-match": '"old"' } }))

    expect(calls).toHaveLength(1)
    expect(calls[0]!.path).toBe(`/assets/${assetId}`)
    expect(calls[0]!.init.method).toBe("GET")
    expect(calls[0]!.init.headers).toEqual({ range: "bytes=2-5", "if-none-match": '"old"' })
    // The handler never handles credentials: the connection adds the token inside its own closure.
    expect(Object.keys(calls[0]!.init.headers).map((name) => name.toLowerCase())).not.toContain("authorization")

    expect(response.status).toBe(206)
    expect(response.headers.get("content-range")).toBe("bytes 2-5/16")
    expect(response.headers.get("etag")).toBe('"server-etag"')
    expect(response.headers.get("content-type")).toBe("video/mp4")
    expect(response.headers.get("cache-control")).toBe("private, immutable, max-age=31536000")
    expect(response.headers.get("www-authenticate")).toBeNull()
    expect(response.headers.get("x-internal")).toBeNull()
    expect(Buffer.from(await response.arrayBuffer())).toEqual(data.subarray(2, 6))
  })

  it("forwards file-manager URLs to GET /files/raw|thumb and only their own query", async () => {
    const paths: string[] = []
    const handler = createAssetProtocolHandler({
      resolveLocal: () => null,
      fetchFromServer: async (path) => { paths.push(path); return new Response("x", { status: 200 }) },
      log: () => {},
    })
    const path = encodeURIComponent("library/Фото/a b.jpg")
    expect((await handler(new Request(`gora-asset://files/raw?path=${path}&x=1`))).status).toBe(200)
    expect((await handler(new Request(`gora-asset://files/thumb?path=${path}&size=256`))).status).toBe(200)
    expect(paths).toEqual([
      `/files/raw?${new URLSearchParams({ path: "library/Фото/a b.jpg" }).toString()}`,
      `/files/thumb?${new URLSearchParams({ path: "library/Фото/a b.jpg", size: "256" }).toString()}`,
    ])
    const local = createAssetProtocolHandler({ resolveLocal: () => null, fetchFromServer: null, log: () => {} })
    expect((await local(new Request(`gora-asset://files/raw?path=${path}`))).status).toBe(404)
  })

  it("passes server errors through and reports an unreachable server as 502", async () => {
    const notFound = createAssetProtocolHandler({
      resolveLocal: () => null,
      fetchFromServer: async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "content-type": "application/json" } }),
      log: () => {},
    })
    expect((await notFound(new Request(`gora-asset://${assetId}`))).status).toBe(404)

    const offline = createAssetProtocolHandler({
      resolveLocal: () => null,
      fetchFromServer: async () => {
        throw new Error("ECONNREFUSED")
      },
      log: () => {},
    })
    const response = await offline(new Request(`gora-asset://${assetId}`))
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ error: "server_unreachable" })
  })
})

describe("Electron registration", () => {
  it("declares the scheme as a standard, secure, streamable scheme and installs the handler on every session", () => {
    registerAssetSchemePrivileges()
    expect(electronMock.protocol.registerSchemesAsPrivileged).toHaveBeenCalledWith([
      { scheme: "gora-asset", privileges: expect.objectContaining({ standard: true, secure: true, stream: true, supportFetchAPI: true }) },
    ])
    const sessions = [0, 1].map(() => ({
      protocol: { isProtocolHandled: vi.fn(() => false), handle: vi.fn(), unhandle: vi.fn() },
    }))
    const handler = installAssetProtocol(sessions as never, { resolveLocal: () => null, fetchFromServer: null })
    for (const electronSession of sessions) {
      expect(electronSession.protocol.handle).toHaveBeenCalledWith("gora-asset", handler)
      expect(electronSession.protocol.unhandle).not.toHaveBeenCalled()
    }
  })
})
