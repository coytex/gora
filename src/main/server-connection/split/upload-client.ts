/**
 * Desktop side of the resumable upload API (server-runtime S15 server,
 * S16 client; plan §7):
 *
 *   POST /uploads {kind, ownerType, ownerId, name, size, sha256, mime}
 *        → {uploadId, received, size, committedAssetId}   (same fingerprint
 *          resumes the pending upload; an already committed one answers 200)
 *   PUT  /uploads/:id  Content-Range: bytes a-b/size, body = that chunk
 *        → 200 {received}            409 {received} when the offset is stale
 *   GET  /uploads/:id  → status (used to re-synchronise after a failure)
 *   POST /uploads/:id/commit → {asset}  (409 {received} while incomplete)
 *
 * Chunks of a few MiB keep every request well inside the server's request
 * timeout; after any transport failure or stale offset the client asks the
 * server where it stands and continues from `received`, so a retried upload
 * never creates a second asset (the uploadId becomes the asset id).
 */
import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { open, stat } from "node:fs/promises"
import { basename } from "node:path"
import { safeFileName } from "../../lib/assets/confine"
import { mimeFromName } from "../../lib/assets/mime"
import { serverQuery, sleep } from "./common"
import type { SplitDeps } from "./types"
import { tm } from "../../lib/i18n"

export const DEFAULT_UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024
/** Consecutive failures (transport or stale offset) before the upload is abandoned. */
export const MAX_UPLOAD_FAILURES = 6

export interface UploadSpec {
  kind: string
  ownerType: string
  ownerId: string
  /** Defaults to the file's basename. */
  name?: string
  /** Defaults to a guess from the name. */
  mime?: string
}

/** What `GET /assets/:id`/`assets.get` know about an asset (see lib/assets/service PublicAsset). */
export interface UploadedAsset {
  id: string
  kind: string
  ownerType: string | null
  ownerId: string | null
  name: string
  mime: string
  size: number
  sha256: string | null
  url: string
}

interface UploadStatus {
  uploadId: string
  received: number
  size: number
  committedAssetId: string | null
}

export class UploadClientError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = "UploadClientError"
  }
}

/** sha256 of a Mac file; `onProgress` reports hashed bytes, `signal` stops the read. */
export function sha256OfFile(path: string, options: { signal?: AbortSignal; onProgress?: (hashed: number) => void } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256")
    let hashed = 0
    const stream = createReadStream(path, options.signal ? { signal: options.signal } : undefined)
    stream
      .on("data", (chunk) => { hash.update(chunk); hashed += chunk.length; options.onProgress?.(hashed) })
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")))
  })
}

/** What the upload API's error codes mean, in the owner's words. */
const UPLOAD_ERROR_KEY: Record<string, string> = {
  too_large: "srvConnection.upload.reason.fileTooLarge",
  payload_too_large: "srvConnection.upload.reason.fileTooLarge",
  sha256_mismatch: "srvConnection.upload.reason.corrupted",
  insufficient_storage: "srvConnection.upload.reason.noSpace",
  forbidden: "srvConnection.upload.reason.noAccess",
  unauthorized: "srvConnection.upload.reason.noAccess",
  not_found: "srvConnection.upload.reason.notFound",
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const body = (await response.json()) as unknown
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function describe(response: Response, body: Record<string, unknown>): string {
  const code = typeof body.error === "string" ? body.error : null
  if (code && UPLOAD_ERROR_KEY[code]) return tm(UPLOAD_ERROR_KEY[code]!)
  if (response.status === 413) return tm(UPLOAD_ERROR_KEY.too_large!)
  if (response.status === 507) return tm(UPLOAD_ERROR_KEY.insufficient_storage!)
  return tm("srvConnection.upload.reason.serverError", { status: response.status })
}

/**
 * Upload one Mac file as an asset owned by `spec.owner*`. Resolves with the
 * committed asset; the server has verified length and sha256 by then.
 */
export async function uploadFileAsset(
  deps: Pick<SplitDeps, "client" | "fetchResource" | "log" | "timing">,
  filePath: string,
  spec: UploadSpec,
  options: {
    signal?: AbortSignal
    onProgress?: (received: number, size: number) => void
    /** The file is being checksummed before the first byte is sent. */
    onPrepare?: (hashed: number, size: number) => void
  } = {},
): Promise<UploadedAsset> {
  const info = await stat(filePath)
  if (!info.isFile()) throw new UploadClientError("not_a_file", tm("srvConnection.upload.notRegular", { name: basename(filePath) }))
  if (info.size === 0) throw new UploadClientError("empty_file", tm("srvConnection.upload.empty", { name: basename(filePath) }))
  const size = info.size
  const name = safeFileName(spec.name ?? basename(filePath))
  const mime = spec.mime ?? mimeFromName(name)
  const sha256 = await sha256OfFile(filePath, { signal: options.signal, onProgress: options.onPrepare && ((hashed) => options.onPrepare!(hashed, info.size)) })
  const chunkBytes = Math.max(64 * 1024, deps.timing?.uploadChunkBytes ?? DEFAULT_UPLOAD_CHUNK_BYTES)
  const { signal } = options

  const begin = await deps.fetchResource("/uploads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: spec.kind, ownerType: spec.ownerType, ownerId: spec.ownerId, name, mime, size, sha256 }),
    signal,
  })
  const begun = await readJson(begin)
  if (begin.status !== 201 && begin.status !== 200) {
    throw new UploadClientError("begin_failed", tm("srvConnection.upload.beginFailed", { reason: describe(begin, begun) }), begin.status)
  }
  const uploadId = typeof begun.uploadId === "string" ? begun.uploadId : null
  if (!uploadId) throw new UploadClientError("begin_malformed", tm("srvConnection.upload.noUploadId"))
  if (typeof begun.committedAssetId === "string") {
    // Same bytes for the same owner were committed earlier: reuse that asset.
    const existing = await serverQuery<UploadedAsset | null>(deps as SplitDeps, "assets.get", { id: begun.committedAssetId }, signal)
    if (existing) return existing
  }
  let received = typeof begun.received === "number" ? begun.received : 0

  const handle = await open(filePath, "r")
  try {
    let failures = 0
    const resync = async (reason: string) => {
      failures += 1
      if (failures > MAX_UPLOAD_FAILURES) {
        throw new UploadClientError("too_many_failures", tm("srvConnection.upload.interrupted", { name }))
      }
      deps.log(`[server-connection] upload ${uploadId} (${name}) interrupted at ${received}/${size}: ${reason}; resuming`)
      await sleep(Math.min(250 * 2 ** (failures - 1), 5_000), signal)
      try {
        const status = await deps.fetchResource(`/uploads/${encodeURIComponent(uploadId)}`, { method: "GET", signal })
        const body = await readJson(status)
        if (status.ok && typeof body.received === "number") received = body.received
        else if (status.status === 404) throw new UploadClientError("upload_gone", tm("srvConnection.upload.gone", { name }))
      } catch (error) {
        if (error instanceof UploadClientError) throw error
        // Still unreachable: the next loop turn retries the same offset.
      }
    }

    while (received < size) {
      const end = Math.min(received + chunkBytes, size) - 1
      const length = end - received + 1
      const chunk = Buffer.allocUnsafe(length)
      const { bytesRead } = await handle.read(chunk, 0, length, received)
      if (bytesRead !== length) throw new UploadClientError("file_changed", tm("srvConnection.upload.changed", { name }))
      let response: Response
      try {
        response = await deps.fetchResource(`/uploads/${encodeURIComponent(uploadId)}`, {
          method: "PUT",
          headers: { "content-range": `bytes ${received}-${end}/${size}`, "content-type": "application/octet-stream" },
          body: chunk,
          signal,
        })
      } catch (error) {
        if (signal?.aborted) throw error
        await resync(error instanceof Error ? error.message : String(error))
        continue
      }
      const body = await readJson(response)
      if (response.ok && typeof body.received === "number") {
        received = body.received
        failures = 0
        options.onProgress?.(received, size)
        continue
      }
      if (response.status === 409 && typeof body.received === "number") {
        // Stale offset (a retried chunk the server already has): continue from its view.
        received = body.received
        failures += 1
        if (failures > MAX_UPLOAD_FAILURES) {
          throw new UploadClientError("too_many_failures", tm("srvConnection.upload.outOfSync", { name }))
        }
        continue
      }
      if (response.status >= 500 || response.status === 408 || response.status === 429) {
        await resync(describe(response, body))
        continue
      }
      throw new UploadClientError("chunk_rejected", tm("srvConnection.upload.rejected", { name, reason: describe(response, body) }), response.status)
    }
  } finally {
    await handle.close()
  }

  for (let attempt = 0; ; attempt += 1) {
    const commit = await deps.fetchResource(`/uploads/${encodeURIComponent(uploadId)}/commit`, { method: "POST", signal })
    const body = await readJson(commit)
    if (commit.ok && body.asset && typeof body.asset === "object") return body.asset as UploadedAsset
    if (commit.status === 409 && typeof body.received === "number" && attempt < 2) {
      // Incomplete (a chunk was lost on the way): send the rest and commit again.
      return uploadFileAsset(deps, filePath, spec, options)
    }
    throw new UploadClientError("commit_failed", tm("srvConnection.upload.commitFailed", { name, reason: describe(commit, body) }), commit.status)
  }
}
