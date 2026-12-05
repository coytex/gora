/**
 * The browser side of the resumable upload API (`POST /uploads`, `PUT /uploads/:id` with Content-Range, `POST .../commit`),
 * the same protocol as the desktop's `src/main/server-connection/split/upload-client.ts` and the same recovery:
 * after any failed or stale chunk the client asks the server where it stands and goes on from `received`, and the same
 * bytes for the same owner make the same upload, so a retry (or a page reload and picking the file again) never makes a
 * second asset.
 */
import { translate } from "../../renderer/lib/i18n"
import { sha256Blob } from "./sha256"

export const DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024
export const MAX_UPLOAD_FAILURES = 6

export interface UploadSpec {
  kind: string
  ownerType: string
  ownerId: string
  name: string
  mime?: string
}

export interface UploadedAsset {
  id: string
  kind: string
  name: string
  mime: string
  size: number
  sha256: string | null
  url: string
}

export class UploadError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = "UploadError"
  }
}

export interface UploadDeps {
  /** An authenticated fetch of a server path (`/uploads/...`). */
  fetch: (path: string, init?: RequestInit) => Promise<Response>
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  chunkBytes?: number
}

export interface UploadOptions {
  signal?: AbortSignal
  onPrepare?: (hashed: number, size: number) => void
  onProgress?: (received: number, size: number) => void
  /** A transient failure the upload recovered from (tests, the tray's «повтор»). */
  onResume?: (received: number, reason: string) => void
}

const REASON_KEY: Record<string, string> = {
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
  if (code && REASON_KEY[code]) return translate(REASON_KEY[code]!)
  if (response.status === 413) return translate(REASON_KEY.too_large!)
  if (response.status === 507) return translate(REASON_KEY.insufficient_storage!)
  if (response.status === 401 || response.status === 403) return translate(REASON_KEY.forbidden!)
  return translate("srvConnection.upload.reason.serverError", { status: response.status })
}

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("aborted", "AbortError"))
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener("abort", () => { clearTimeout(timer); reject(new DOMException("aborted", "AbortError")) }, { once: true })
  })

/** Upload a File as an asset of `spec`'s owner; resolves with the committed asset (length and sha256 verified by the server). */
export async function uploadFile(file: Blob, spec: UploadSpec, deps: UploadDeps, options: UploadOptions = {}): Promise<UploadedAsset> {
  const { signal } = options
  const name = spec.name
  const size = file.size
  if (size === 0) throw new UploadError("empty_file", translate("srvConnection.upload.empty", { name }))
  const sleep = deps.sleep ?? defaultSleep
  const chunkBytes = Math.max(64 * 1024, deps.chunkBytes ?? DEFAULT_CHUNK_BYTES)
  const sha256 = await sha256Blob(file, { signal, ...(options.onPrepare ? { onProgress: options.onPrepare } : {}) })

  const begin = await deps.fetch("/uploads", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: spec.kind, ownerType: spec.ownerType, ownerId: spec.ownerId, name, mime: spec.mime ?? (file.type || "application/octet-stream"), size, sha256 }),
    signal,
  })
  const begun = await readJson(begin)
  if (begin.status !== 201 && begin.status !== 200) {
    throw new UploadError("begin_failed", translate("srvConnection.upload.beginFailed", { reason: describe(begin, begun) }), begin.status)
  }
  const uploadId = typeof begun.uploadId === "string" ? begun.uploadId : null
  if (!uploadId) throw new UploadError("begin_malformed", translate("srvConnection.upload.noUploadId"))
  if (typeof begun.committedAssetId === "string") {
    // The same bytes for the same owner were committed earlier: that asset is the answer.
    return { id: begun.committedAssetId, kind: spec.kind, name, mime: spec.mime ?? file.type, size, sha256, url: `/assets/${begun.committedAssetId}` }
  }
  let received = typeof begun.received === "number" ? begun.received : 0
  if (received > 0) options.onResume?.(received, "resumed")
  options.onProgress?.(received, size)

  let failures = 0
  const resync = async (reason: string): Promise<void> => {
    failures += 1
    if (failures > MAX_UPLOAD_FAILURES) throw new UploadError("too_many_failures", translate("srvConnection.upload.interrupted", { name }))
    options.onResume?.(received, reason)
    await sleep(Math.min(250 * 2 ** (failures - 1), 5_000), signal)
    try {
      const status = await deps.fetch(`/uploads/${encodeURIComponent(uploadId)}`, { method: "GET", signal })
      const body = await readJson(status)
      if (status.ok && typeof body.received === "number") received = body.received
      else if (status.status === 404) throw new UploadError("upload_gone", translate("srvConnection.upload.gone", { name }))
    } catch (error) {
      if (error instanceof UploadError || signal?.aborted) throw error
      // Still unreachable: the next turn of the loop tries the same offset again.
    }
  }

  while (received < size) {
    const end = Math.min(received + chunkBytes, size) - 1
    let response: Response
    try {
      response = await deps.fetch(`/uploads/${encodeURIComponent(uploadId)}`, {
        method: "PUT",
        headers: { "content-range": `bytes ${received}-${end}/${size}`, "content-type": "application/octet-stream" },
        body: file.slice(received, end + 1),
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
      // A stale offset (a chunk the server already has): go on from its view.
      received = body.received
      failures += 1
      if (failures > MAX_UPLOAD_FAILURES) throw new UploadError("too_many_failures", translate("srvConnection.upload.outOfSync", { name }))
      continue
    }
    if (response.status >= 500 || response.status === 408 || response.status === 429) {
      await resync(describe(response, body))
      continue
    }
    throw new UploadError("chunk_rejected", translate("srvConnection.upload.rejected", { name, reason: describe(response, body) }), response.status)
  }

  for (let attempt = 0; ; attempt += 1) {
    const commit = await deps.fetch(`/uploads/${encodeURIComponent(uploadId)}/commit`, { method: "POST", signal })
    const body = await readJson(commit)
    if (commit.ok && body.asset && typeof body.asset === "object") return body.asset as UploadedAsset
    if (commit.status === 409 && typeof body.received === "number" && attempt < 2) {
      // Incomplete (a chunk was lost on the way): send the rest and commit again.
      received = body.received
      while (received < size) {
        const end = Math.min(received + chunkBytes, size) - 1
        const put = await deps.fetch(`/uploads/${encodeURIComponent(uploadId)}`, {
          method: "PUT",
          headers: { "content-range": `bytes ${received}-${end}/${size}`, "content-type": "application/octet-stream" },
          body: file.slice(received, end + 1),
          signal,
        })
        const putBody = await readJson(put)
        if (!put.ok || typeof putBody.received !== "number") throw new UploadError("chunk_rejected", translate("srvConnection.upload.rejected", { name, reason: describe(put, putBody) }), put.status)
        received = putBody.received
        options.onProgress?.(received, size)
      }
      continue
    }
    throw new UploadError("commit_failed", translate("srvConnection.upload.commitFailed", { name, reason: describe(commit, body) }), commit.status)
  }
}
