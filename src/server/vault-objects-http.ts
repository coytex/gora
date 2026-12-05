import type { IncomingMessage, ServerResponse } from "node:http"
import type { DeviceRegistry } from "./auth"
import { parseBearerToken } from "./auth"
import type { ReservedPathHandler } from "./http"
import type { VaultTransport } from "../shared/vault/types"
import { VaultError } from "../shared/vault/errors"

/** Largest ciphertext object the store accepts (manifests, kind 2). */
const MAX_OBJECT_BYTES = 16 * 1024 * 1024
const HEX32 = /^[0-9a-f]{32}$/, HEX64 = /^[0-9a-f]{64}$/

function reply(res: ServerResponse, status: number, body: unknown) {
  const bytes = JSON.stringify(body)
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(bytes), "Cache-Control": "no-store" })
  res.end(bytes)
}
async function readBody(req: IncomingMessage, length: number): Promise<Uint8Array | null> {
  const body = Buffer.allocUnsafe(length)
  let offset = 0
  for await (const chunk of req) {
    const bytes = chunk as Buffer
    if (offset + bytes.length > length) return null
    bytes.copy(body, offset)
    offset += bytes.length
  }
  return offset === length ? new Uint8Array(body.buffer, body.byteOffset, length) : null
}

/**
 * Binary ciphertext segments for the vault (same store and device ownership
 * as the `vaultStore.putObject` / `vaultStore.object` tRPC procedures, which
 * stay for older desktops). tRPC sends bytes through superjson as a JSON
 * number array, about 3.7 bytes on the wire per byte; this path sends them raw.
 *
 *   PUT /vault-objects/<vaultId>/<sessionId>/<objectId>?kind=1|2   body: ciphertext
 *   GET /vault-objects/<vaultId>/<objectId>                        → ciphertext
 */
export function createVaultObjectsHandler(options: {
  registry: Pick<DeviceRegistry, "authenticate">
  transport(deviceId: string): VaultTransport
}): ReservedPathHandler {
  return async (req: IncomingMessage, res: ServerResponse, pathname: string) => {
    const token = parseBearerToken(req.headers.authorization)
    const device = token ? options.registry.authenticate(token) : null
    if (!device) { reply(res, 401, { error: "unauthorized" }); return }
    if (req.headers.origin !== undefined) { reply(res, 403, { error: "forbidden" }); return }
    const parts = pathname.split("/").slice(2)
    const query = new URL(req.url ?? pathname, "http://server").searchParams
    try {
      if (req.method === "PUT" && parts.length === 3 && HEX32.test(parts[0]) && HEX32.test(parts[1]) && HEX64.test(parts[2])) {
        const kind = Number(query.get("kind"))
        const length = Number(req.headers["content-length"])
        if ((kind !== 1 && kind !== 2) || !Number.isSafeInteger(length) || length < 16 || length > MAX_OBJECT_BYTES || req.headers["transfer-encoding"] !== undefined) {
          reply(res, 400, { error: "invalid_request" }); return
        }
        const bytes = await readBody(req, length)
        if (!bytes) { reply(res, 400, { error: "length_mismatch" }); return }
        await options.transport(device.id).putObject(parts[0], parts[1], parts[2], bytes, kind)
        res.writeHead(204, { "Cache-Control": "no-store" }).end()
        return
      }
      if (req.method === "GET" && parts.length === 2 && HEX32.test(parts[0]) && HEX64.test(parts[1])) {
        const bytes = await options.transport(device.id).object(parts[0], parts[1])
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": bytes.length, "Cache-Control": "no-store" })
        res.end(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length))
        return
      }
      reply(res, 404, { error: "not_found" })
    } catch (error) {
      if (error instanceof VaultError) { reply(res, 409, { error: "vault", code: error.code }); return }
      throw error
    }
  }
}
