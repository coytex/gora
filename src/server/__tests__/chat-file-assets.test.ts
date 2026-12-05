/**
 * `GET /assets/:id` for files an agent delivered (CONTRACT C2): the right
 * Content-Type and Content-Length, Range, and Content-Disposition (inline for
 * images/pdf/text, attachment otherwise, with filename*=UTF-8''<name>).
 */
import { mkdtempSync, rmSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AssetStore, createMemoryAssetRepository } from "../../main/lib/assets/service"
import { publicProcedure, router } from "../../main/lib/trpc"
import { assetOwnerArea } from "../../main/lib/trpc/routers/assets"
import { SERVER_PROTOCOL_VERSION, type ServerHealth } from "../../shared/server-protocol"
import { contentDisposition, createAssetsHandler, isInlineMime } from "../assets"
import type { DeviceRegistry } from "../auth"
import { createServerHttp, type ServerHttp } from "../http"
import { createUploadsHandler } from "../uploads"
import { createModelsHandler } from "../models"

const TOKEN = "device-token-0123456789abcdef"
const registry = {
  authenticate: (token: string) => (token === TOKEN ? { id: "device-1", role: { preset: "owner" } } : null),
  roleOf: () => ({ preset: "owner" }),
  onRevoked: () => () => {},
  onAccessChanged: () => () => {},
} as unknown as DeviceRegistry
const health = (): ServerHealth => ({ serverId: "s", profileId: "p", protocolVersion: SERVER_PROTOCOL_VERSION, leaseEpoch: 1 })
const auth = (extra: Record<string, string> = {}) => ({ authorization: `Bearer ${TOKEN}`, ...extra })

describe("chat-file assets over HTTP", () => {
  let root: string
  let store: AssetStore
  let http: ServerHttp
  let base: string
  const make = (name: string, mime: string | undefined, body = "0123456789") =>
    store.createFromBufferSync({ kind: "chat-file", ownerType: "chat", ownerId: "c1", name, mime, data: Buffer.from(body) }).id

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "gora-chatfile-http-"))
    store = new AssetStore({ roots: () => ({ assets: join(root, "data", "assets"), staging: join(root, "staging") }), repo: createMemoryAssetRepository() })
    http = createServerHttp({
      router: router({ ping: publicProcedure.query(() => "ok") }),
      registry,
      health,
      bootstrap: async (_req, res) => { res.statusCode = 404; res.end() },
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

  it("serves a PDF inline with length and type, and honours Range", async () => {
    const id = make("Отчёт 1.pdf", undefined)
    const response = await fetch(`${base}/assets/${id}`, { headers: auth() })
    expect(response.headers.get("content-type")).toBe("application/pdf")
    expect(response.headers.get("content-length")).toBe("10")
    const disposition = response.headers.get("content-disposition")!
    expect(disposition.startsWith("inline;")).toBe(true)
    expect(disposition).toContain(`filename*=UTF-8''${encodeURIComponent("Отчёт 1.pdf")}`)
    await response.arrayBuffer()
    const part = await fetch(`${base}/assets/${id}`, { headers: auth({ range: "bytes=2-4" }) })
    expect(part.status).toBe(206)
    expect(part.headers.get("content-range")).toBe("bytes 2-4/10")
    expect(await part.text()).toBe("234")
  })

  it("offers an APK, a zip and an unknown type as downloads, and HTML/SVG never inline", async () => {
    for (const [name, mime] of [["app-debug.apk", undefined], ["a.zip", undefined], ["page.html", undefined], ["logo.svg", undefined], ["data.bin", "application/octet-stream"]] as const) {
      const response = await fetch(`${base}/assets/${make(name, mime)}`, { headers: auth() })
      expect(response.headers.get("content-disposition"), name).toMatch(/^attachment;/)
      expect(response.headers.get("x-content-type-options")).toBe("nosniff")
      await response.arrayBuffer()
    }
  })

  it("shows images, markdown, csv and json inline", async () => {
    for (const name of ["shot.png", "notes.md", "t.csv", "d.json", "a.txt", "clip.mp4"]) {
      const response = await fetch(`${base}/assets/${make(name, undefined)}`, { headers: auth() })
      expect(response.headers.get("content-disposition"), name).toMatch(/^inline;/)
      await response.arrayBuffer()
    }
  })

  it("keeps quotes and non-ASCII out of the plain filename parameter", () => {
    expect(contentDisposition('a"b.pdf', "application/pdf")).toBe(`inline; filename="a_b.pdf"; filename*=UTF-8''a%22b.pdf`)
    expect(isInlineMime("text/html; charset=utf-8")).toBe(false)
    expect(isInlineMime("application/vnd.android.package-archive")).toBe(false)
  })

  it("maps composer uploads and delivered files to the chats area for restricted devices", () => {
    expect(assetOwnerArea("chat")).toBe("chats")
    expect(assetOwnerArea("chat-upload")).toBe("chats")
  })
})
