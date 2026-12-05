/**
 * `gora-asset://<assetId>` for the renderer (server-runtime slice S15, plan §7).
 *
 * Diary media, space sources and project icons are referenced by asset id;
 * the renderer puts `gora-asset://<id>` straight into `<img>`, `<video>`,
 * `<audio>` or `fetch()` and this protocol handler turns it into bytes:
 *
 *   local target   → the asset store resolves the id inside the assets root
 *                    (realpath + prefix confinement) and the file is streamed
 *                    from disk with full `Range` support (206/416).
 *   server target  → `GET /assets/:id` is forwarded through the server
 *                    connection, which adds the bearer token *inside the main
 *                    process*; the incoming `Range`/`If-None-Match` headers go
 *                    up, and 200/206/304/404 with `Content-Range`, `ETag`,
 *                    `Content-Type`, `Cache-Control` come back unchanged. The
 *                    token never reaches the renderer or this module.
 *
 * `registerAssetSchemePrivileges()` must run before `app.whenReady()` (Electron
 * requires scheme privileges to be declared once, early); the handler is then
 * installed on every session the windows use (`installAssetProtocol`).
 */
import { protocol, type Session } from "electron"
import { createReadStream } from "node:fs"
import { Readable } from "node:stream"
import { contentRangeHeader, parseRangeHeader, unsatisfiableRangeHeader } from "../../lib/assets/range"
import { GORA_ASSET_SCHEME, parseAssetUrl, type AssetFile } from "../../lib/assets/service"

export { GORA_ASSET_SCHEME }

/** Response headers passed through from the server (never auth-related ones). */
const PASSTHROUGH_HEADERS = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
  "etag",
  "cache-control",
  "content-disposition",
] as const

/** Request headers forwarded to the server (conditional and range requests). */
const FORWARDED_REQUEST_HEADERS = ["range", "if-none-match", "if-range", "accept"] as const

export interface AssetProtocolDeps {
  /** Local target: resolve an asset to a confined file on this machine; null when unknown. */
  resolveLocal: (assetId: string) => AssetFile | null
  /**
   * Server target: authenticated fetch of a server path (`/assets/<id>`); the
   * implementation (ServerConnection) adds the token and protocol header.
   * Null on the local target.
   */
  fetchFromServer:
    | ((path: string, init: { method: string; headers: Record<string, string>; signal?: AbortSignal }) => Promise<Response>)
    | null
  log?: (message: string) => void
  /**
   * Local target with a file manager (`GORA_LOCAL_FILES_ROOT`): resolve a
   * drive path to a confined regular file. Thumbnails fall back to the image.
   */
  resolveLocalDriveFile?: (path: string) => Promise<{ abs: string; size: number; mime: string } | null>
}

export type AssetProtocolHandler = (request: Request) => Promise<Response>

function jsonResponse(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra },
  })
}

/** Declare the scheme as standard/secure/streamable so media elements and fetch() accept it. */
export function registerAssetSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: GORA_ASSET_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
    },
  ])
}

function localResponse(request: Request, file: AssetFile): Response {
  const headers: Record<string, string> = {
    "Content-Type": file.record.mime,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, immutable, max-age=31536000",
    "X-Content-Type-Options": "nosniff",
  }
  if (file.record.sha256) headers.ETag = `"${file.record.sha256}"`
  const ifNoneMatch = request.headers.get("if-none-match")
  if (headers.ETag && ifNoneMatch && ifNoneMatch.split(",").some((tag) => tag.trim() === headers.ETag)) {
    return new Response(null, { status: 304, headers: { ETag: headers.ETag, "Cache-Control": headers["Cache-Control"]! } })
  }
  const range = parseRangeHeader(request.headers.get("range"), file.size)
  if (range.kind === "unsatisfiable") {
    return new Response(null, {
      status: 416,
      headers: { ...headers, "Content-Range": unsatisfiableRangeHeader(file.size), "Content-Length": "0" },
    })
  }
  const start = range.kind === "range" ? range.start : 0
  const end = range.kind === "range" ? range.end : file.size - 1
  const status = range.kind === "range" ? 206 : 200
  const length = file.size === 0 ? 0 : end - start + 1
  headers["Content-Length"] = String(length)
  if (range.kind === "range") headers["Content-Range"] = contentRangeHeader(start, end, file.size)
  if (request.method === "HEAD" || length === 0) return new Response(null, { status, headers })
  const body = Readable.toWeb(createReadStream(file.path, { start, end })) as unknown as ReadableStream
  return new Response(body, { status, headers })
}

async function serverResponse(
  request: Request,
  assetId: string,
  fetchFromServer: NonNullable<AssetProtocolDeps["fetchFromServer"]>,
  log: (message: string) => void,
  serverPath = `/assets/${encodeURIComponent(assetId)}`,
): Promise<Response> {
  const headers: Record<string, string> = {}
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name)
    if (value) headers[name] = value
  }
  let upstream: Response
  try {
    upstream = await fetchFromServer(serverPath, {
      method: request.method,
      headers,
      signal: request.signal,
    })
  } catch (error) {
    log(`[asset-protocol] server fetch of ${assetId} failed: ${error instanceof Error ? error.message : String(error)}`)
    return jsonResponse(502, { error: "server_unreachable" })
  }
  const passthrough: Record<string, string> = {}
  for (const name of PASSTHROUGH_HEADERS) {
    const value = upstream.headers.get(name)
    if (value) passthrough[name] = value
  }
  const bodyless = request.method === "HEAD" || upstream.status === 304 || upstream.status === 204
  return new Response(bodyless ? null : upstream.body, { status: upstream.status, headers: passthrough })
}

/**
 * `gora-asset://files/raw?path=<rootId/rel>` and `gora-asset://files/thumb?path=…&size=…`:
 * the file manager's bytes, forwarded to `GET /files/raw|thumb` (server target only).
 */
export function parseFilesUrl(url: string): string | null {
  let parsed: URL
  try { parsed = new URL(url) } catch { return null }
  if (parsed.hostname !== "files" || (parsed.pathname !== "/raw" && parsed.pathname !== "/thumb")) return null
  const path = parsed.searchParams.get("path")
  if (!path) return null
  const query = new URLSearchParams({ path })
  const size = parsed.searchParams.get("size")
  if (parsed.pathname === "/thumb" && size && /^\d{2,4}$/.test(size)) query.set("size", size)
  if (parsed.pathname === "/raw" && parsed.searchParams.get("download") === "1") query.set("download", "1")
  return `/files${parsed.pathname}?${query.toString()}`
}

/** The handler itself, kept free of Electron state so it can be exercised with a fake fetch. */
export function createAssetProtocolHandler(deps: AssetProtocolDeps): AssetProtocolHandler {
  const log = deps.log ?? ((message: string) => console.warn(message))
  return async (request) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return jsonResponse(405, { error: "method_not_allowed" }, { Allow: "GET, HEAD" })
    }
    const filesPath = parseFilesUrl(request.url)
    if (filesPath) {
      if (deps.fetchFromServer) return serverResponse(request, "files", deps.fetchFromServer, log, filesPath)
      const drivePath = new URL(`http://x${filesPath}`).searchParams.get("path") ?? ""
      const file = deps.resolveLocalDriveFile ? await deps.resolveLocalDriveFile(drivePath).catch(() => null) : null
      if (!file) return jsonResponse(404, { error: "not_found" })
      return localResponse(request, { path: file.abs, size: file.size, external: false, record: { mime: file.mime, sha256: null } } as unknown as AssetFile)
    }
    const assetId = parseAssetUrl(request.url)
    if (!assetId) return jsonResponse(400, { error: "invalid_asset_url" })
    try {
      if (deps.fetchFromServer) return await serverResponse(request, assetId, deps.fetchFromServer, log)
      const file = deps.resolveLocal(assetId)
      if (!file) return jsonResponse(404, { error: "not_found" })
      return localResponse(request, file)
    } catch (error) {
      log(`[asset-protocol] ${assetId}: ${error instanceof Error ? error.message : String(error)}`)
      return jsonResponse(500, { error: "internal_error" })
    }
  }
}

/** Serve `gora-asset://` on every session the app's windows use. */
export function installAssetProtocol(sessions: Session[], deps: AssetProtocolDeps): AssetProtocolHandler {
  const handler = createAssetProtocolHandler(deps)
  for (const electronSession of sessions) {
    if (electronSession.protocol.isProtocolHandled(GORA_ASSET_SCHEME)) {
      electronSession.protocol.unhandle(GORA_ASSET_SCHEME)
    }
    electronSession.protocol.handle(GORA_ASSET_SCHEME, handler)
  }
  return handler
}
