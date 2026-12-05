/**
 * Resumable uploads of the headless server (server-runtime slice S15, plan §7).
 * Mounted by `./http.ts` after bearer authentication:
 *
 *   POST   /uploads                 {kind, ownerType?, ownerId?, name, size, sha256, mime?}
 *                                   → 201 {uploadId, received, size, committedAssetId}
 *                                   (the same fingerprint returns the pending upload)
 *   GET    /uploads/:id             → {uploadId, received, size, committedAssetId}
 *   PUT    /uploads/:id             body = next chunk; `Content-Range: bytes a-b/size`
 *                                   must start at `received` → 200 status, 409 {received}
 *   POST   /uploads/:id/commit      verifies length + sha256, publishes atomically,
 *                                   inserts the row (id = uploadId) → 200 {asset}
 *   DELETE /uploads/:id             drops a pending upload → 204
 *
 * Chunks are bounded by the server's request timeout (30 s), so clients send
 * pieces of a few MiB and resume from `received` after any failure; the
 * store's size caps apply to the declared and the actual byte counts.
 */
import type { IncomingMessage, ServerResponse } from "node:http"
import { z } from "zod"
import { ASSET_ID_PATTERN, ASSET_KIND_PATTERN } from "../main/lib/assets/confine"
import { parseContentRangeHeader } from "../main/lib/assets/range"
import {
  MAX_ASSET_NAME_LENGTH,
  MAX_UPLOAD_BYTES,
  toPublicAsset,
  UploadError,
  type AssetStore,
} from "../main/lib/assets/service"
import type { ReservedPathHandler } from "./http"
import { EXT_LIMITS, PLUGIN_ZIP_ASSET_KIND } from "../shared/plugin-ext"

export const UPLOADS_PREFIX = "/uploads"
/** Upper bound of the JSON body of `POST /uploads`. */
export const MAX_UPLOAD_JSON_BYTES = 64 * 1024

const beginUploadSchema = z.object({
  kind: z.string().regex(ASSET_KIND_PATTERN),
  ownerType: z.string().min(1).max(64).nullable().optional(),
  ownerId: z.string().min(1).max(200).nullable().optional(),
  name: z.string().trim().min(1).max(MAX_ASSET_NAME_LENGTH),
  mime: z.string().max(150).nullable().optional(),
  size: z.number().int().positive().max(MAX_UPLOAD_BYTES),
  sha256: z.string().regex(/^[0-9a-fA-F]{64}$/),
})

export interface UploadsHandlerOptions {
  store: AssetStore
  log?: (message: string) => void
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(payload)),
    "Cache-Control": "no-store",
    ...headers,
  })
  res.end(payload)
}

async function readJsonBody(req: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buffer = chunk as Buffer
    total += buffer.length
    if (total > limit) throw new UploadError("payload_too_large", 413, "Request body is too large")
    chunks.push(buffer)
  }
  if (total === 0) throw new UploadError("invalid_json", 400, "Request body is required")
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"))
  } catch {
    throw new UploadError("invalid_json", 400, "Request body is not valid JSON")
  }
}

/** `/uploads/<id>[/commit]` → parts, or null for anything else. */
export function parseUploadsPath(pathname: string): { uploadId: string; action: "status" | "commit" } | null {
  if (!pathname.startsWith(`${UPLOADS_PREFIX}/`)) return null
  const segments = pathname.slice(UPLOADS_PREFIX.length + 1).split("/")
  if (segments.length === 0 || segments.length > 2) return null
  let uploadId: string
  try {
    uploadId = decodeURIComponent(segments[0]!)
  } catch {
    return null
  }
  if (!ASSET_ID_PATTERN.test(uploadId)) return null
  if (segments.length === 1) return { uploadId, action: "status" }
  return segments[1] === "commit" ? { uploadId, action: "commit" } : null
}

export function createUploadsHandler(options: UploadsHandlerOptions): ReservedPathHandler {
  const { store } = options
  const log = options.log ?? ((message: string) => console.log(message))

  const handle = async (req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> => {
    if (pathname === UPLOADS_PREFIX) {
      if (req.method !== "POST") {
        sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST" })
        return
      }
      const parsed = beginUploadSchema.safeParse(await readJsonBody(req, MAX_UPLOAD_JSON_BYTES))
      if (!parsed.success) {
        sendJson(res, 400, { error: "invalid_input", issues: parsed.error.issues.map((issue) => issue.message) })
        return
      }
      // A plugin archive is small by contract: the ceiling is checked before anything is staged.
      if (parsed.data.kind === PLUGIN_ZIP_ASSET_KIND && parsed.data.size > EXT_LIMITS.archiveBytes) {
        sendJson(res, 413, { error: "payload_too_large" })
        return
      }
      const status = store.beginUpload({ ...parsed.data, sha256: parsed.data.sha256.toLowerCase() })
      sendJson(res, status.committedAssetId ? 200 : 201, status)
      return
    }

    const target = parseUploadsPath(pathname)
    if (!target) {
      sendJson(res, 404, { error: "not_found" })
      return
    }

    if (target.action === "commit") {
      if (req.method !== "POST") {
        sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST" })
        return
      }
      // Drain any (ignored) body before answering.
      for await (const _chunk of req) void _chunk
      const { asset, status } = await store.commitUpload(target.uploadId)
      sendJson(res, 200, { ...status, asset: toPublicAsset(asset) })
      return
    }

    switch (req.method) {
      case "GET":
      case "HEAD": {
        const status = store.getUpload(target.uploadId)
        if (!status) {
          sendJson(res, 404, { error: "not_found" })
          return
        }
        sendJson(res, 200, status)
        return
      }
      case "PUT":
      case "PATCH": {
        let range: ReturnType<typeof parseContentRangeHeader>
        try {
          range = parseContentRangeHeader(req.headers["content-range"])
        } catch (error) {
          sendJson(res, 400, { error: "invalid_content_range", message: (error as Error).message })
          return
        }
        const status = await store.appendUpload(target.uploadId, req, range)
        sendJson(res, 200, status)
        return
      }
      case "DELETE": {
        const existed = store.abortUpload(target.uploadId)
        if (!existed) {
          sendJson(res, 404, { error: "not_found" })
          return
        }
        res.writeHead(204, { "Cache-Control": "no-store" })
        res.end()
        return
      }
      default:
        sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET, HEAD, PUT, PATCH, DELETE" })
    }
  }

  return async (req, res, pathname) => {
    try {
      await handle(req, res, pathname)
    } catch (error) {
      if (error instanceof UploadError) {
        // The request body may not be consumed yet (e.g. a 409 range mismatch
        // decided from headers); let the client stop sending and resume.
        req.resume()
        sendJson(res, error.status, { error: error.code, message: error.message, ...error.extra })
        return
      }
      log(`[server] upload ${pathname} failed: ${error instanceof Error ? error.message : String(error)}`)
      if (!res.headersSent) sendJson(res, 500, { error: "internal_error" })
      else res.destroy()
    }
  }
}
