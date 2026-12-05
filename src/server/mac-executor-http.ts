import type { IncomingMessage, ServerResponse } from "node:http"
import type { DeviceRegistry } from "./auth"
import { parseBearerToken } from "./auth"
import type { ExecutorEndpoint } from "./mac-executor/endpoint"
import type { ReservedPathHandler } from "./http"

const MAX_PAIRING_BYTES = 8192

function reply(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    ...(status === 401 ? { "WWW-Authenticate": "Bearer" } : {}),
    ...(status === 405 ? { Allow: "POST" } : {}),
  })
  res.end(payload)
}

async function readInput(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += bytes.byteLength
    if (size > MAX_PAIRING_BYTES) throw new RangeError("Pairing body too large")
    chunks.push(bytes)
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)))
}

/** Existing device authentication enrolls a Mac public key; only the separate
 * owner confirmation on that Mac establishes trust. This endpoint grants no
 * capability and never accepts passwords, API tokens or private keys in JSON. */
export function createExecutorPairingsHandler(options: {
  registry: Pick<DeviceRegistry, "authenticate">
  getEndpoint(): Pick<ExecutorEndpoint, "pairDevice"> | undefined
}): ReservedPathHandler {
  return async (req, res, pathname) => {
    const token = parseBearerToken(req.headers.authorization)
    if (!token || !options.registry.authenticate(token)) {
      reply(res, 401, { error: "unauthorized" })
      return
    }
    if (pathname !== "/executor/pairings") {
      reply(res, 404, { error: "not_found" })
      return
    }
    if (req.url !== "/executor/pairings" || req.headers.origin !== undefined) {
      reply(res, 400, { error: "invalid_pairing_request" })
      return
    }
    if (req.method !== "POST") {
      reply(res, 405, { error: "method_not_allowed" })
      return
    }
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) {
      reply(res, 415, { error: "json_required" })
      return
    }
    const length = req.headers["content-length"]
    if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > MAX_PAIRING_BYTES)) {
      reply(res, 413, { error: "body_too_large" })
      return
    }
    const endpoint = options.getEndpoint()
    if (!endpoint) {
      reply(res, 503, { error: "executor_unavailable" })
      return
    }
    try {
      const input = await readInput(req)
      const result = await endpoint.pairDevice(token, input as Parameters<ExecutorEndpoint["pairDevice"]>[1])
      reply(res, 200, result)
    } catch (error) {
      // Never return validation input, endpoint internals or key material.
      reply(res, error instanceof RangeError ? 413 : 400, {
        error: error instanceof RangeError ? "body_too_large" : "invalid_pairing_request",
      })
    }
  }
}
