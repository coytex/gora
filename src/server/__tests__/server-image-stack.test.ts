/** /installer through the real HTTP stack (createServerHttp): the token is checked first, then the role; only an owner device reaches the handler. */
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { publicProcedure, router } from "../../main/lib/trpc"
import { SERVER_PROTOCOL_VERSION, type ServerHealth } from "../../shared/server-protocol"
import type { DeviceRole } from "../../shared/device-roles"
import { createServerHttp, type ServerHttp } from "../http"
import { createServerImageHandler } from "../server-image-http"

const devices: Record<string, { id: string; role: DeviceRole }> = {
  "owner-token": { id: "owner", role: { preset: "owner" } },
  "viewer-token": { id: "viewer", role: { preset: "viewer" } },
  "projects-token": { id: "projects", role: { preset: "projects" } },
}
// Only the part of DeviceRegistry the transport touches on a reserved path (no database needed).
const registry = {
  authenticate: (token: string) => devices[token] ?? null,
  roleOf: (id: string) => Object.values(devices).find((device) => device.id === id)?.role ?? null,
  onAccessChanged: () => () => undefined,
  onRevoked: () => () => undefined,
} as never
const health = { name: "Gora server", version: "0.0.0", protocolVersion: SERVER_PROTOCOL_VERSION, startedAt: 0 } as unknown as ServerHealth

let http: ServerHttp
let base = ""
beforeAll(async () => {
  http = createServerHttp({
    router: router({ ping: publicProcedure.query(() => "pong") }),
    registry,
    health: () => health,
    bootstrap: async (_req, res) => { res.statusCode = 404; res.end() },
    serverImage: createServerImageHandler({ env: { GORA_IMAGE: "gora-server:1" }, selfRef: async () => "", imageId: async () => "sha256:x", inspect: async () => 0, log: () => undefined }),
    log: () => {},
    keepAliveMs: 1_000,
  })
  await new Promise<void>((resolve) => http.server.listen(0, "127.0.0.1", resolve))
  base = `http://127.0.0.1:${(http.server.address() as AddressInfo).port}`
})
afterAll(async () => { await http.close() })

describe("GET /installer/image-info through createServerHttp", () => {
  it("is 401 without a token, 403 for a non-owner device, and answers an owner device", async () => {
    expect((await fetch(`${base}/installer/image-info`)).status).toBe(401)
    expect((await fetch(`${base}/installer/image-info`, { headers: { authorization: "Bearer nope" } })).status).toBe(401)
    for (const token of ["viewer-token", "projects-token"]) {
      expect((await fetch(`${base}/installer/image-info`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(403)
      expect((await fetch(`${base}/installer/image`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(403)
    }
    const ok = await fetch(`${base}/installer/image-info`, { headers: { authorization: "Bearer owner-token" } })
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ available: true, ref: "gora-server:1", id: "sha256:x" })
  })
})
