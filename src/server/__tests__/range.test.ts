/**
 * `GET /assets/:id` and `/uploads` of the headless server (server-runtime
 * slice S15): bearer auth before anything else, 206 + Content-Range + ETag,
 * 304/416, path traversal and tampered rows refused, and a chunked upload
 * that resumes and publishes exactly once. Plain vitest: the transport runs
 * against a duck-typed device registry and an in-memory asset repository.
 */
import { createHash } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AssetStore, createMemoryAssetRepository, type AssetRecord } from "../../main/lib/assets/service"
import { publicProcedure, router } from "../../main/lib/trpc"
import { SERVER_PROTOCOL_VERSION, type ServerHealth } from "../../shared/server-protocol"
import { createAssetsHandler } from "../assets"
import type { DeviceRegistry } from "../auth"
import { createServerHttp, type ServerHttp } from "../http"
import { createUploadsHandler } from "../uploads"
import { createModelsHandler } from "../models"

const TOKEN = "device-token-0123456789abcdef"
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")
const auth = (extra: Record<string, string> = {}) => ({ authorization: `Bearer ${TOKEN}`, ...extra })

const FILES_ONLY_TOKEN = "device-token-files-only-0123456789"
const HUB_READER_TOKEN = "device-token-hub-reader-0123456789"
const areasWith = (levels: Record<string, string>) => ({
  preset: "custom",
  permissions: {
    areas: { chats: "none", projects: "none", terminal: "none", files: "none", hub: "none", settings: "none", devices: "none", mac: "none", vault: "none", ...levels },
    fileScope: "projects",
  },
})
const registry = {
  authenticate: (token: string) =>
    token === TOKEN
      ? { id: "device-1", role: { preset: "owner" } }
      : token === FILES_ONLY_TOKEN
        ? { id: "device-files", role: areasWith({ files: "read" }) }
        : token === HUB_READER_TOKEN
          ? { id: "device-hub", role: areasWith({ hub: "read" }) }
          : null,
  roleOf: () => ({ preset: "owner" }),
  onRevoked: () => () => {},
  onAccessChanged: () => () => {},
} as unknown as DeviceRegistry

const health = (): ServerHealth => ({ serverId: "s", profileId: "p", protocolVersion: SERVER_PROTOCOL_VERSION, leaseEpoch: 1 })

describe("assets and uploads over HTTP", () => {
  let root: string
  let repo: ReturnType<typeof createMemoryAssetRepository>
  let store: AssetStore
  let http: ServerHttp
  let base: string
  const data = Buffer.alloc(1000)
  for (let i = 0; i < data.length; i += 1) data[i] = i % 251
  let asset: AssetRecord

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "gora-range-"))
    repo = createMemoryAssetRepository()
    store = new AssetStore({ roots: () => ({ assets: join(root, "data", "assets"), staging: join(root, "staging") }), repo })
    asset = store.createFromBufferSync({ kind: "diary-attachment", ownerType: "diary-entry", ownerId: "e1", name: "clip.mp4", data })
    http = createServerHttp({
      router: router({ ping: publicProcedure.query(() => "ok") }),
      registry,
      health,
      bootstrap: async (_req, res) => {
        res.statusCode = 404
        res.end()
      },
      assets: createAssetsHandler({ store, log: () => {} }),
      uploads: createUploadsHandler({ store, log: () => {} }),
      models: createModelsHandler({ modelsDir: join(root, "models"), log: () => {} }),
      log: () => {},
    })
    await new Promise<void>((resolve) => http.server.listen(0, "127.0.0.1", resolve))
    base = `http://127.0.0.1:${(http.server.address() as AddressInfo).port}`
  })

  afterAll(async () => {
    await http.close()
    rmSync(root, { recursive: true, force: true })
  })

  it("requires a valid device token before touching any asset", async () => {
    const anonymous = await fetch(`${base}/assets/${asset.id}`)
    expect(anonymous.status).toBe(401)
    expect(anonymous.headers.get("www-authenticate")).toBe("Bearer")
    const wrong = await fetch(`${base}/assets/${asset.id}`, { headers: { authorization: "Bearer nope" } })
    expect(wrong.status).toBe(401)
    expect((await fetch(`${base}/uploads`, { method: "POST" })).status).toBe(401)
    // Offline device models too: device token required, then a plain 404 for unknown files.
    expect((await fetch(`${base}/models/vosk-model-small-ru-0.22.zip`)).status).toBe(401)
    expect((await fetch(`${base}/models/vosk-model-small-ru-0.22.zip`, { headers: auth() })).status).toBe(404)
  })

  it("serves a restricted device only assets of areas its role reads", async () => {
    // The clip is a diary attachment: hub data.
    const filesOnly = await fetch(`${base}/assets/${asset.id}`, { headers: { authorization: `Bearer ${FILES_ONLY_TOKEN}` } })
    expect(filesOnly.status).toBe(404)
    const hubReader = await fetch(`${base}/assets/${asset.id}`, { headers: { authorization: `Bearer ${HUB_READER_TOKEN}` } })
    expect(hubReader.status).toBe(200)
    await hubReader.arrayBuffer()
  })

  it("serves the whole asset with ETag, Accept-Ranges and a private immutable cache policy", async () => {
    const response = await fetch(`${base}/assets/${asset.id}`, { headers: auth() })
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("video/mp4")
    expect(response.headers.get("content-length")).toBe("1000")
    expect(response.headers.get("accept-ranges")).toBe("bytes")
    expect(response.headers.get("etag")).toBe(`"${sha(data)}"`)
    expect(response.headers.get("cache-control")).toBe("private, immutable, max-age=31536000")
    expect(Buffer.from(await response.arrayBuffer())).toEqual(data)

    const head = await fetch(`${base}/assets/${asset.id}`, { method: "HEAD", headers: auth() })
    expect(head.status).toBe(200)
    expect(head.headers.get("content-length")).toBe("1000")
    expect((await head.arrayBuffer()).byteLength).toBe(0)
  })

  it("answers Range requests with 206 and Content-Range", async () => {
    const middle = await fetch(`${base}/assets/${asset.id}`, { headers: auth({ range: "bytes=100-199" }) })
    expect(middle.status).toBe(206)
    expect(middle.headers.get("content-range")).toBe("bytes 100-199/1000")
    expect(middle.headers.get("content-length")).toBe("100")
    expect(middle.headers.get("etag")).toBe(`"${sha(data)}"`)
    expect(Buffer.from(await middle.arrayBuffer())).toEqual(data.subarray(100, 200))

    const tail = await fetch(`${base}/assets/${asset.id}`, { headers: auth({ range: "bytes=-10" }) })
    expect(tail.status).toBe(206)
    expect(tail.headers.get("content-range")).toBe("bytes 990-999/1000")
    expect(Buffer.from(await tail.arrayBuffer())).toEqual(data.subarray(990))

    const open = await fetch(`${base}/assets/${asset.id}`, { headers: auth({ range: "bytes=995-" }) })
    expect(open.status).toBe(206)
    expect(open.headers.get("content-range")).toBe("bytes 995-999/1000")

    const beyond = await fetch(`${base}/assets/${asset.id}`, { headers: auth({ range: "bytes=1000-" }) })
    expect(beyond.status).toBe(416)
    expect(beyond.headers.get("content-range")).toBe("bytes */1000")

    const notModified = await fetch(`${base}/assets/${asset.id}`, { headers: auth({ "if-none-match": `"${sha(data)}"` }) })
    expect(notModified.status).toBe(304)
  })

  it("refuses traversal, tampered rows, external references and unknown ids with 404", async () => {
    for (const path of ["/assets/..%2F..%2Fetc%2Fpasswd", "/assets/%2Fetc%2Fpasswd", "/assets/UPPERCASE-ID", "/assets/", "/assets"]) {
      const response = await fetch(`${base}${path}`, { headers: auth() })
      expect(response.status, path).toBe(404)
    }
    expect((await fetch(`${base}/assets/unknownid000000`, { headers: auth() })).status).toBe(404)

    repo.rows.set("tampered0000000", { ...asset, id: "tampered0000000", relativePath: "../../../../etc/passwd" })
    expect((await fetch(`${base}/assets/tampered0000000`, { headers: auth() })).status).toBe(404)

    repo.rows.set("external0000000", { ...asset, id: "external0000000", relativePath: null, externalPath: "/etc/hosts" })
    const external = await fetch(`${base}/assets/external0000000`, { headers: auth() })
    expect(external.status).toBe(404)
    expect(await external.json()).toEqual({ error: "asset_external" })

    repo.rows.set("deleted00000000", { ...asset, id: "deleted00000000", deletedAt: 1 })
    expect((await fetch(`${base}/assets/deleted00000000`, { headers: auth() })).status).toBe(404)

    expect((await fetch(`${base}/assets/${asset.id}`, { method: "POST", headers: auth() })).status).toBe(405)
  })

  it("uploads in resumable chunks, retries from `received` and publishes one asset", async () => {
    const payload = Buffer.from("resumable-upload-payload-0123456789")
    const begin = await fetch(`${base}/uploads`, {
      method: "POST",
      headers: auth({ "content-type": "application/json" }),
      body: JSON.stringify({ kind: "space-source", ownerType: "space", ownerId: "sp1", name: "notes.txt", size: payload.length, sha256: sha(payload) }),
    })
    expect(begin.status).toBe(201)
    const begun = (await begin.json()) as { uploadId: string; received: number }
    expect(begun.received).toBe(0)

    const put = (start: number, end: number, body: Buffer) =>
      fetch(`${base}/uploads/${begun.uploadId}`, {
        method: "PUT",
        headers: auth({ "content-range": `bytes ${start}-${end}/${payload.length}`, "content-type": "application/octet-stream" }),
        body: Uint8Array.from(body),
      })

    const first = await put(0, 9, payload.subarray(0, 10))
    expect(first.status).toBe(200)
    expect(await first.json()).toMatchObject({ received: 10 })

    // Network retry of the same chunk: refused with the offset to resume from.
    const duplicate = await put(0, 9, payload.subarray(0, 10))
    expect(duplicate.status).toBe(409)
    expect(await duplicate.json()).toMatchObject({ error: "range_mismatch", received: 10 })

    const early = await fetch(`${base}/uploads/${begun.uploadId}/commit`, { method: "POST", headers: auth() })
    expect(early.status).toBe(409)
    expect(await early.json()).toMatchObject({ error: "incomplete", received: 10 })

    const status = await fetch(`${base}/uploads/${begun.uploadId}`, { headers: auth() })
    expect(await status.json()).toMatchObject({ uploadId: begun.uploadId, received: 10, size: payload.length })

    const rest = await put(10, payload.length - 1, payload.subarray(10))
    expect(await rest.json()).toMatchObject({ received: payload.length })

    const commit = await fetch(`${base}/uploads/${begun.uploadId}/commit`, { method: "POST", headers: auth() })
    expect(commit.status).toBe(200)
    const committed = (await commit.json()) as { asset: { id: string; url: string; sha256: string } }
    expect(committed.asset).toMatchObject({ id: begun.uploadId, url: `gora-asset://${begun.uploadId}`, sha256: sha(payload) })

    const again = await fetch(`${base}/uploads/${begun.uploadId}/commit`, { method: "POST", headers: auth() })
    expect(((await again.json()) as { asset: { id: string } }).asset.id).toBe(begun.uploadId)
    const samePost = await fetch(`${base}/uploads`, {
      method: "POST",
      headers: auth({ "content-type": "application/json" }),
      body: JSON.stringify({ kind: "space-source", ownerType: "space", ownerId: "sp1", name: "notes.txt", size: payload.length, sha256: sha(payload) }),
    })
    expect(samePost.status).toBe(200)
    expect(await samePost.json()).toMatchObject({ uploadId: begun.uploadId, committedAssetId: begun.uploadId })
    expect(repo.list({ kind: "space-source" })).toHaveLength(1)

    const download = await fetch(`${base}/assets/${begun.uploadId}`, { headers: auth({ range: "bytes=0-9" }) })
    expect(download.status).toBe(206)
    expect(download.headers.get("content-type")).toBe("text/plain")
    expect(Buffer.from(await download.arrayBuffer())).toEqual(payload.subarray(0, 10))

    const invalid = await fetch(`${base}/uploads`, {
      method: "POST",
      headers: auth({ "content-type": "application/json" }),
      body: JSON.stringify({ kind: "../evil", name: "x", size: 1, sha256: "zz" }),
    })
    expect(invalid.status).toBe(400)
    expect((await fetch(`${base}/uploads/unknownid000000`, { headers: auth() })).status).toBe(404)
  })
})
