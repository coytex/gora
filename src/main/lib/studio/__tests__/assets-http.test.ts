/** What Студия stores is served by the existing `GET /assets/:id`: Range for the video player to the owner's devices, nothing to a restricted one. */
import { mkdtempSync, rmSync } from "node:fs"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { SERVER_PROTOCOL_VERSION, type ServerHealth } from "../../../../shared/server-protocol"
import { createAssetsHandler } from "../../../../server/assets"
import type { DeviceRegistry } from "../../../../server/auth"
import { createServerHttp, type ServerHttp } from "../../../../server/http"
import { createUploadsHandler } from "../../../../server/uploads"
import { createModelsHandler } from "../../../../server/models"
import { AssetStore, createMemoryAssetRepository } from "../../assets/service"
import { STUDIO_IMAGE_KIND, STUDIO_INPUT_KIND, STUDIO_OWNER, STUDIO_VIDEO_KIND } from "../../assets/ids"
import { publicProcedure, router } from "../../trpc"

const OWNER = "owner-token-0123456789abcdef"
const VIEWER = "viewer-token-0123456789abcdef"
const roles = { [OWNER]: { id: "device-1", role: { preset: "owner" } }, [VIEWER]: { id: "device-2", role: { preset: "viewer" } } } as const
const registry = {
  authenticate: (token: string) => roles[token as keyof typeof roles] ?? null,
  roleOf: (id: string) => Object.values(roles).find((entry) => entry.id === id)?.role ?? null,
  onRevoked: () => () => {},
  onAccessChanged: () => () => {},
} as unknown as DeviceRegistry
const health = (): ServerHealth => ({ serverId: "s", profileId: "p", protocolVersion: SERVER_PROTOCOL_VERSION, leaseEpoch: 1 })
const as = (token: string, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${token}`, ...extra })

describe("Студия files over HTTP", () => {
  let root: string
  let store: AssetStore
  let http: ServerHttp
  let base: string
  let video: string
  let image: string
  let input: string
  const mp4 = Buffer.concat([Buffer.alloc(4), Buffer.from("ftypisom"), Buffer.alloc(88, 1)])

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "gora-studio-http-"))
    store = new AssetStore({ roots: () => ({ assets: join(root, "data", "assets"), staging: join(root, "staging") }), repo: createMemoryAssetRepository() })
    video = store.createFromBufferSync({ kind: STUDIO_VIDEO_KIND, ownerType: STUDIO_OWNER, ownerId: "g1", name: "studio-g1-1.mp4", mime: "video/mp4", data: mp4 }).id
    image = store.createFromBufferSync({ kind: STUDIO_IMAGE_KIND, ownerType: STUDIO_OWNER, ownerId: "g1", name: "studio-g1-2.png", mime: "image/png", data: Buffer.from("png-bytes") }).id
    input = store.createFromBufferSync({ kind: STUDIO_INPUT_KIND, ownerType: STUDIO_OWNER, name: "ref.webp", mime: "image/webp", data: Buffer.from("webp-bytes") }).id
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

  it("serves a generated video inline with its type, and answers Range requests the player makes", async () => {
    const whole = await fetch(`${base}/assets/${video}`, { headers: as(OWNER) })
    expect(whole.status).toBe(200)
    expect(whole.headers.get("content-type")).toBe("video/mp4")
    expect(whole.headers.get("accept-ranges")).toBe("bytes")
    expect(whole.headers.get("content-disposition")!.startsWith("inline;")).toBe(true)
    expect(Buffer.from(await whole.arrayBuffer()).equals(mp4)).toBe(true)
    const part = await fetch(`${base}/assets/${video}`, { headers: as(OWNER, { range: "bytes=4-11" }) })
    expect(part.status).toBe(206)
    expect(part.headers.get("content-range")).toBe(`bytes 4-11/${mp4.length}`)
    expect(Buffer.from(await part.arrayBuffer()).equals(mp4.subarray(4, 12))).toBe(true)
    expect((await fetch(`${base}/assets/${video}`, { headers: as(OWNER, { range: "bytes=999-" }) })).status).toBe(416)
  })

  it("serves pictures and reference images to the owner's devices", async () => {
    for (const [id, type] of [[image, "image/png"], [input, "image/webp"]] as const) {
      const response = await fetch(`${base}/assets/${id}`, { headers: as(OWNER) })
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toBe(type)
      await response.arrayBuffer()
    }
  })

  it("does not serve them to a restricted device, or without a token", async () => {
    for (const id of [video, image, input]) {
      expect((await fetch(`${base}/assets/${id}`, { headers: as(VIEWER) })).status).toBe(404)
      expect((await fetch(`${base}/assets/${id}`)).status).toBe(401)
    }
  })
})
