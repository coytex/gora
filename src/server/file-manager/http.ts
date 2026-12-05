/**
 * `GET|HEAD /files/raw?path=<rootId/rel>[&download=1|&open=1]`,
 * `GET /files/thumb?path=…&size=<64..2048>` and
 * `GET /files/zip?path=…&path=…[&name=<file>.zip]` / `POST /files/zip {paths, name?}`
 * of the headless server, mounted by `../http.ts` after a device token was
 * accepted (agent tokens never reach reserved paths).
 *
 * raw:   200 / 206 `Content-Range` / 304 (ETag from size+mtime) / 416 / 404;
 *        `download=1` asks for a Save-As download (attachment, RFC 6266
 *        filename with an ASCII fallback and the UTF-8 `filename*`).
 *        `open=1` (a viewer the owner opened, never a download, a drag
 *        prefetch or the Finder disk) records the file in «Недавние».
 * thumb: a JPEG made by ffmpeg (images and the first second of videos),
 *        at most `maxThumbJobs` ffmpeg runs at once (others wait, 503 when
 *        too many wait), cached under `cacheDir` by path+size+mtime; the cache
 *        is trimmed to `thumbCacheBytes`, least recently used first. Without
 *        ffmpeg, small images are served as they are, anything else is 415.
 * zip:   a streamed zip of files and folders (symbolic links and reserved
 *        names left out; for a restricted device also every entry outside
 *        its scope or sensitive there, e.g. `.git` internals, keys, `.env`,
 *        databases). It has no Content-Length (it is made on the fly)
 *        and cannot be resumed; POST takes long selections and refuses
 *        browser origins like the staged writes do.
 *
 * Staged writes (the Mac's «Gora» Finder disk): bodies are bounded by the
 * server's request timeout, so a large file arrives as chunks.
 *   PUT    /files/incoming/<id>?offset=N   body: ≤ 16 MiB at byte N   → 204
 *   POST   /files/incoming/<id>/commit     {path, size, base}          → 200 entry, 409 conflict
 *   DELETE /files/incoming/<id>                                         → 204
 */
import { FILE_PATH_UNAVAILABLE, FILE_PERMISSION_DENIED } from "../../shared/file-error-causes"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { constants, createReadStream, type Dirent } from "node:fs"
import { access, lstat, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises"
import type { IncomingMessage, ServerResponse } from "node:http"
import { basename, extname, join } from "node:path"
import { contentRangeHeader, parseRangeHeader, unsatisfiableRangeHeader } from "../../main/lib/assets/range"
import type { ReservedPathCaller, ReservedPathHandler } from "../http"
import { assertDeviceDrivePath, deviceScopeOf, isPathInScope } from "../../main/lib/device-file-scope"
import { deviceRoleForbidden } from "../../main/lib/trpc/device-access"
import { DEVICE_ROLE_FORBIDDEN } from "../../shared/device-roles"
import { FileManagerError, MAX_INCOMING_CHUNK_BYTES, validateName, type FileManager } from "./core"
import { createZipWriter } from "./zip"
import { tm } from "../../main/lib/i18n"

export const FILES_PREFIX = "/files"
const THUMB_FALLBACK_MAX_BYTES = 15 * 1024 * 1024
const MAX_ZIP_PATHS = 1000

export interface FilesHandlerOptions {
  getFileManager: () => FileManager
  /** Thumbnail cache (profile data, never the shared tree). */
  cacheDir: string
  /** ffmpeg binary; null disables generated thumbnails. */
  ffmpegPath?: string | null
  /** ffmpeg runs at once (default 3). */
  maxThumbJobs?: number
  /** Thumbnail cache size cap (default 512 MiB). */
  thumbCacheBytes?: number
  /** The owner opened a file through `raw?open=1` (for «Недавние»). */
  onOpen?: (path: string) => void
  log?: (message: string) => void
}

const scopeContextOf = (caller: ReservedPathCaller) => ({
  identity: { kind: "device" as const, deviceId: caller.deviceId },
  devicePermissions: caller.permissions,
  deviceRoleValue: caller.role,
})

/**
 * True when the calling device's role opens every drive path in `paths`
 * (always true without a caller). `write`: the request writes there (agent
 * and tool config then needs `settings` in full).
 */
export function callerMayReach(caller: ReservedPathCaller | undefined, paths: readonly string[], options: { write?: boolean } = {}): boolean {
  if (!caller) return true
  const ctx = scopeContextOf(caller)
  try {
    for (const path of paths) assertDeviceDrivePath(ctx, path, options)
    return true
  } catch {
    return false
  }
}

/** For a restricted caller: may it read the real path `abs`? null = not confined. */
function readFilterOf(caller: ReservedPathCaller | undefined): ((abs: string) => boolean) | null {
  if (!caller) return null
  const scope = deviceScopeOf(scopeContextOf(caller))
  return scope ? (abs) => isPathInScope(abs, scope, caller.permissions) : null
}

/** 403 with the same fields (and readable message) a refused tRPC call carries. */
function sendPathForbidden(res: ServerResponse, caller: ReservedPathCaller | undefined): void {
  const scope = caller ? (deviceScopeOf(scopeContextOf(caller)) ?? undefined) : undefined
  const role = caller?.role ?? { preset: "custom" as const }
  const message = deviceRoleForbidden(role, "path", "files", scope).message
  sendJson(res, 403, { error: "forbidden", cause: DEVICE_ROLE_FORBIDDEN, reason: "path", area: "files", role: role.preset, message })
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": String(Buffer.byteLength(payload)), "Cache-Control": "no-store", ...headers })
  res.end(payload)
}

/** RFC 6266: an ASCII fallback (non-ASCII → `_`, keeping the extension) plus the exact UTF-8 name. */
export function contentDisposition(name: string, download: boolean): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\%;]/g, "_")
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `${download ? "attachment" : "inline"}; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

function etagMatches(header: string | string[] | undefined, etag: string): boolean {
  const value = Array.isArray(header) ? header.join(",") : header
  return Boolean(value?.split(",").map((c) => c.trim()).some((c) => c === "*" || c === etag || c === `W/${etag}`))
}

/** Types a browser may render inline; everything else is served as a download-safe octet stream. */
const INLINE_SAFE = /^(image\/(png|jpeg|gif|webp|bmp|x-icon)|video\/|audio\/|application\/pdf|text\/plain|text\/markdown|text\/csv|application\/json)/
/** Images ffmpeg can decode into a thumbnail or a large preview (TIFF included; SVG never: it is a document). */
const THUMB_IMAGE = /^image\/(png|jpeg|gif|webp|bmp|x-icon|heic|tiff)$/
const THUMB_EXT = /\.(tiff?|heic|heif)$/i

function runFfmpeg(ffmpeg: string, input: string, size: number, isVideo: boolean): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const args = ["-v", "error", ...(isVideo ? ["-ss", "1"] : []), "-i", input, "-frames:v", "1",
      "-vf", `scale=${size}:${size}:force_original_aspect_ratio=decrease`, "-f", "image2", "-c:v", "mjpeg", "-q:v", "5", "pipe:1"]
    const child = spawn(ffmpeg, args, { stdio: ["ignore", "pipe", "ignore"] })
    const chunks: Buffer[] = []
    let total = 0
    const timer = setTimeout(() => child.kill("SIGKILL"), 20_000)
    child.stdout.on("data", (chunk: Buffer) => { total += chunk.length; if (total > 8 * 1024 * 1024) child.kill("SIGKILL"); else chunks.push(chunk) })
    child.once("error", (error) => { clearTimeout(timer); reject(error) })
    child.once("close", (code) => { clearTimeout(timer); const out = Buffer.concat(chunks); code === 0 && out.length > 0 ? resolve(out) : reject(new Error(`ffmpeg exited ${code}`)) })
  })
}

/** At most `limit` tasks at once; at most `maxWaiting` queued (then `null`: busy). */
function createLimiter(limit: number, maxWaiting = 200) {
  let running = 0
  const waiting: Array<() => void> = []
  return async function <T>(task: () => Promise<T>): Promise<T | null> {
    if (running >= limit) {
      if (waiting.length >= maxWaiting) return null
      await new Promise<void>((resolve) => waiting.push(resolve))
    }
    running++
    try { return await task() } finally { running--; waiting.shift()?.() }
  }
}

export function createFilesHandler(options: FilesHandlerOptions): ReservedPathHandler {
  const log = options.log ?? ((message: string) => console.log(message))
  const ffmpeg = options.ffmpegPath === undefined ? "ffmpeg" : options.ffmpegPath
  const limitThumbs = createLimiter(Math.max(1, options.maxThumbJobs ?? 3))
  const thumbCacheBytes = options.thumbCacheBytes ?? 512 * 1024 * 1024
  const inflight = new Map<string, Promise<Buffer>>()
  let cacheBytes: number | null = null
  let trimming = false
  let lastTrim = 0

  /** Least recently used first: a cache hit bumps the file's mtime (at most once an hour). */
  let pendingBytes = 0
  async function trimCache(added: number): Promise<void> {
    pendingBytes += added
    if (trimming) return
    if (cacheBytes !== null && cacheBytes + pendingBytes <= thumbCacheBytes && Date.now() - lastTrim < 3600_000) {
      cacheBytes += pendingBytes; pendingBytes = 0; return
    }
    trimming = true
    pendingBytes = 0
    try {
      const files: Array<{ path: string; size: number; used: number }> = []
      for (const bucket of await readdir(options.cacheDir).catch(() => [] as string[])) {
        for (const dirent of await readdir(join(options.cacheDir, bucket), { withFileTypes: true }).catch(() => [] as Dirent[])) {
          if (!dirent.isFile() || dirent.name.endsWith(".tmp")) continue
          const path = join(options.cacheDir, bucket, dirent.name)
          const info = await lstat(path).catch(() => null)
          if (info) files.push({ path, size: info.size, used: info.mtimeMs })
        }
      }
      let total = files.reduce((sum, file) => sum + file.size, 0)
      if (total > thumbCacheBytes) {
        files.sort((a, b) => a.used - b.used)
        for (const file of files) {
          if (total <= thumbCacheBytes * 0.8) break
          await rm(file.path, { force: true }).catch(() => {})
          total -= file.size
        }
      }
      cacheBytes = total
      lastTrim = Date.now()
    } finally {
      trimming = false
      // Thumbnails written while this pass ran are counted (and trimmed) now.
      if (pendingBytes) void trimCache(0).catch(() => {})
    }
  }

  async function serveRaw(req: IncomingMessage, res: ServerResponse, path: string, download: boolean, open = false) {
    const file = await options.getFileManager().openForRead(path)
    const etag = `"${createHash("sha1").update(`${file.size}:${file.mtimeMs}`).digest("hex")}"`
    const mime = INLINE_SAFE.test(file.mime) ? file.mime : "application/octet-stream"
    const headers: Record<string, string> = {
      "Content-Type": mime, "Accept-Ranges": "bytes", "Cache-Control": "private, no-cache", ETag: etag,
      "Last-Modified": new Date(file.mtimeMs).toUTCString(),
      "Content-Disposition": contentDisposition(file.name, download || mime === "application/octet-stream"),
      "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox",
    }
    if (etagMatches(req.headers["if-none-match"], etag)) { res.writeHead(304, { ETag: etag }); res.end(); return }
    const range = parseRangeHeader(req.headers.range, file.size)
    if (range.kind === "unsatisfiable") {
      res.writeHead(416, { ...headers, "Content-Range": unsatisfiableRangeHeader(file.size), "Content-Length": "0" }); res.end(); return
    }
    const start = range.kind === "range" ? range.start : 0
    const end = range.kind === "range" ? range.end : file.size - 1
    const length = file.size === 0 ? 0 : end - start + 1
    headers["Content-Length"] = String(length)
    if (range.kind === "range") headers["Content-Range"] = contentRangeHeader(start, end, file.size)
    res.writeHead(range.kind === "range" ? 206 : 200, headers)
    // Only an explicit open counts (downloads, drag prefetch and the Finder disk
    // read here too); a player asks for many ranges, so only the first one counts.
    if (open && !download && req.method === "GET" && start === 0) { try { options.onOpen?.(path) } catch { /* advisory */ } }
    if (req.method === "HEAD" || length === 0) { res.end(); return }
    const stream = createReadStream(file.abs, { start, end })
    stream.on("error", (error) => { log(`[server] file stream failed: ${error.message}`); res.destroy(error) })
    res.on("close", () => stream.destroy())
    stream.pipe(res)
  }

  async function serveThumb(res: ServerResponse, path: string, size: number) {
    const file = await options.getFileManager().openForRead(path)
    const isImage = THUMB_IMAGE.test(file.mime) || THUMB_EXT.test(file.name)
    const isVideo = file.mime.startsWith("video/")
    if (!isImage && !isVideo) { sendJson(res, 415, { error: "no_thumbnail" }); return }
    const key = createHash("sha1").update(`${file.abs}\0${file.size}\0${file.mtimeMs}\0${size}`).digest("hex")
    const cached = join(options.cacheDir, key.slice(0, 2), `${key}.jpg`)
    const send = (body: Buffer, type: string) => {
      res.writeHead(200, { "Content-Type": type, "Content-Length": String(body.length), "Cache-Control": "private, max-age=86400", ETag: `"${key}"`, "X-Content-Type-Options": "nosniff" })
      res.end(body)
    }
    try {
      const body = await readFile(cached)
      const info = await stat(cached).catch(() => null)
      if (info && Date.now() - info.mtimeMs > 3600_000) void utimes(cached, new Date(), new Date()).catch(() => {})
      send(body, "image/jpeg"); return
    } catch { /* not cached yet */ }
    if (ffmpeg) {
      try {
        // Concurrent requests for the same thumbnail share one ffmpeg run.
        let pending = inflight.get(key)
        if (!pending) {
          pending = (async () => {
            const jpeg = await limitThumbs(() => runFfmpeg(ffmpeg, file.abs, size, isVideo))
            if (!jpeg) throw Object.assign(new Error("busy"), { busy: true })
            await mkdir(join(options.cacheDir, key.slice(0, 2)), { recursive: true })
            const temp = `${cached}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
            await writeFile(temp, jpeg); await rename(temp, cached)
            void trimCache(jpeg.length).catch(() => {})
            return jpeg
          })()
          inflight.set(key, pending)
          void pending.finally(() => inflight.delete(key)).catch(() => {})
        }
        send(await pending, "image/jpeg"); return
      } catch (error) {
        if ((error as { busy?: boolean }).busy) { sendJson(res, 503, { error: "busy" }, { "Retry-After": "2" }); return }
        log(`[server] thumbnail failed (${error instanceof Error ? error.message : String(error)})`)
      }
    }
    if (isImage && file.size <= THUMB_FALLBACK_MAX_BYTES && /^image\/(png|jpeg|gif|webp|bmp)$/.test(file.mime)) {
      send(await readFile(file.abs), file.mime); return
    }
    sendJson(res, 415, { error: "no_thumbnail" })
  }

  /** Files and folders of the selection as zip entries (confined, links and reserved names left out). */
  async function serveZip(req: IncomingMessage, res: ServerResponse, paths: string[], wanted: string | null, caller: ReservedPathCaller | undefined) {
    const fm = options.getFileManager()
    const mayRead = readFilterOf(caller)
    if (!paths.length || paths.length > MAX_ZIP_PATHS) { sendJson(res, 400, { error: "invalid_request", message: tm("srvFiles.http.pickCount") }); return }
    const located = await Promise.all(paths.map((path) => fm.locate(path)))
    let name = wanted?.trim() || (located.length === 1 ? `${located[0]!.kind === "dir" ? basename(located[0]!.abs) : basename(located[0]!.abs, extname(located[0]!.abs)) || basename(located[0]!.abs)}.zip` : `${tm("srvFiles.archiveName")}.zip`)
    if (!/\.zip$/i.test(name)) name = `${name}.zip`
    try { name = validateName(name) } catch { name = `${tm("srvFiles.archiveName")}.zip` }
    res.writeHead(200, {
      "Content-Type": "application/zip", "Content-Disposition": contentDisposition(name, true), "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    })
    if (req.method === "HEAD") { res.end(); return }
    const abort = new AbortController()
    res.on("close", () => { if (!res.writableFinished) abort.abort() })
    const zip = createZipWriter(res, { signal: abort.signal, level: 6 })
    const tops = new Set<string>()
    const walk = async (abs: string, entryName: string): Promise<void> => {
      abort.signal.throwIfAborted()
      const info = await lstat(abs).catch(() => null)
      if (!info || info.isSymbolicLink()) return
      // Outside a restricted caller's scope (or sensitive there): left out, folder and all.
      if (mayRead && !mayRead(abs)) return
      if (info.isFile()) {
        // An unreadable file is left out; a read error later still ends the download (truncated).
        if (!(await access(abs, constants.R_OK).then(() => true, () => false))) return
        const source = createReadStream(abs)
        await zip.addFile(entryName, source, { size: info.size, mtimeMs: info.mtimeMs, mode: info.mode & 0o777 })
        return
      }
      if (!info.isDirectory()) return
      await zip.addDirectory(entryName, { mtimeMs: info.mtimeMs })
      for (const dirent of await readdir(abs, { withFileTypes: true }).catch(() => [] as Dirent[])) {
        if (dirent.isSymbolicLink() || !fm.isVisibleName(dirent.name, true)) continue
        await walk(join(abs, dirent.name), `${entryName}/${dirent.name}`)
      }
    }
    try {
      for (const item of located) {
        let top = basename(item.abs)
        for (let n = 2; tops.has(top); n++) top = `${basename(item.abs, extname(item.abs))} (${n})${extname(item.abs)}`
        tops.add(top)
        await walk(item.abs, top)
      }
      await zip.finish()
    } catch (error) {
      if (!abort.signal.aborted) log(`[server] zip download failed: ${error instanceof Error ? error.message : String(error)}`)
      res.destroy()
    }
  }

  async function readJson(req: IncomingMessage, max: number): Promise<unknown> {
    let raw = ""
    for await (const chunk of req) { raw += chunk; if (raw.length > max) throw Object.assign(new Error("too large"), { status: 413 }) }
    try { return JSON.parse(raw) } catch { return null }
  }

  async function serveIncoming(req: IncomingMessage, res: ServerResponse, rest: string, url: URL, caller: ReservedPathCaller | undefined) {
    const match = /^\/([0-9a-f]{32})(\/commit)?$/.exec(rest)
    if (!match) { sendJson(res, 404, { error: "not_found" }); return }
    const [, id, commit] = match
    const fm = options.getFileManager()
    if (req.method === "PUT" && !commit) {
      const length = Number(req.headers["content-length"]), offset = Number(url.searchParams.get("offset"))
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_INCOMING_CHUNK_BYTES || !Number.isSafeInteger(offset) || offset < 0 || req.headers["transfer-encoding"] !== undefined) {
        sendJson(res, 400, { error: "invalid_request" }); return
      }
      await fm.writeIncoming({ id: id!, offset, length, body: req })
      res.writeHead(204, { "Cache-Control": "no-store" }).end(); return
    }
    if (req.method === "POST" && commit) {
      let raw = ""
      for await (const chunk of req) { raw += chunk; if (raw.length > 16_384) { sendJson(res, 413, { error: "too_large" }); return } }
      const body = (() => { try { return JSON.parse(raw) as { path?: unknown; size?: unknown; base?: unknown } } catch { return null } })()
      if (!body || typeof body.path !== "string" || body.path.length > 4096 || !Number.isSafeInteger(body.size) || (body.size as number) < 0 || (body.base !== null && typeof body.base !== "string")) {
        sendJson(res, 400, { error: "invalid_request" }); return
      }
      if (!callerMayReach(caller, [body.path], { write: true })) { sendPathForbidden(res, caller); return }
      sendJson(res, 200, await fm.commitIncoming({ id: id!, path: body.path, size: body.size as number, base: body.base as string | null })); return
    }
    if (req.method === "DELETE" && !commit) { await fm.abortIncoming(id!); res.writeHead(204, { "Cache-Control": "no-store" }).end(); return }
    sendJson(res, 405, { error: "method_not_allowed" })
  }

  return async (req, res, pathname, caller) => {
    const url = new URL(req.url ?? "/", "http://localhost")
    const incoming = pathname.startsWith(`${FILES_PREFIX}/incoming/`)
    const zipPost = pathname === `${FILES_PREFIX}/zip` && req.method === "POST"
    if (!incoming && !zipPost && req.method !== "GET" && req.method !== "HEAD") { sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET, HEAD" }); return }
    const path = url.searchParams.get("path") ?? ""
    try {
      if (incoming || zipPost) {
        // Same rule as /vault-objects: native clients only, never a browser page.
        if (req.headers.origin !== undefined) { sendJson(res, 403, { error: "forbidden" }); return }
      }
      if (incoming) return await serveIncoming(req, res, pathname.slice(`${FILES_PREFIX}/incoming`.length), url, caller)
      if ((pathname === `${FILES_PREFIX}/raw` || pathname === `${FILES_PREFIX}/thumb`) && !callerMayReach(caller, [path])) { sendPathForbidden(res, caller); return }
      if (pathname === `${FILES_PREFIX}/raw`) return await serveRaw(req, res, path, url.searchParams.get("download") === "1", url.searchParams.get("open") === "1")
      if (pathname === `${FILES_PREFIX}/thumb`) {
        const size = Math.min(2048, Math.max(64, Number(url.searchParams.get("size")) || 256))
        return await serveThumb(res, path, size)
      }
      if (pathname === `${FILES_PREFIX}/zip`) {
        if (zipPost) {
          const body = await readJson(req, 1024 * 1024) as { paths?: unknown; name?: unknown } | null
          if (!body || !Array.isArray(body.paths) || !body.paths.every((p) => typeof p === "string" && p.length <= 4096) || (body.name !== undefined && typeof body.name !== "string")) {
            sendJson(res, 400, { error: "invalid_request" }); return
          }
          if (!callerMayReach(caller, body.paths as string[])) { sendPathForbidden(res, caller); return }
          return await serveZip(req, res, body.paths as string[], (body.name as string | undefined) ?? null, caller)
        }
        const zipPaths = url.searchParams.getAll("path")
        if (!callerMayReach(caller, zipPaths)) { sendPathForbidden(res, caller); return }
        return await serveZip(req, res, zipPaths, url.searchParams.get("name"), caller)
      }
      sendJson(res, 404, { error: "not_found" })
    } catch (error) {
      if (res.headersSent) { res.destroy(); return }
      if ((error as { status?: number }).status === 413) { sendJson(res, 413, { error: "too_large" }); return }
      if (error instanceof FileManagerError) {
        const status = error.code === "OUTSIDE_ROOT" ? 403 : !incoming ? 404 : error.code === "CONFLICT" || error.code === "EXISTS" ? 409
          : error.code === "INVALID_NAME" || error.code === "TOO_LARGE" ? 400 : error.code === "NOT_A_DIRECTORY" || error.code === "NOT_A_FILE" ? 409 : 404
        // `cause` tells a path refusal from a role refusal (DEVICE_ROLE_FORBIDDEN): a /files 403 never ends a session.
        sendJson(res, status, { error: error.code.toLowerCase(), message: error.message, ...(error.code === "OUTSIDE_ROOT" ? { cause: FILE_PATH_UNAVAILABLE } : {}) }); return
      }
      const errno = (error as NodeJS.ErrnoException).code
      if (errno === "ENOSPC") { sendJson(res, 507, { error: "no_space" }); return }
      if (errno === "EACCES" || errno === "EPERM") { sendJson(res, 403, { error: "forbidden", cause: FILE_PERMISSION_DENIED, message: tm("srvConnection.fileManager.noPermission") }); return }
      throw error
    }
  }
}

/** Probe for ffmpeg once at startup. */
export async function findFfmpeg(candidates = ["/usr/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/opt/homebrew/bin/ffmpeg"]): Promise<string | null> {
  for (const candidate of candidates) { try { if ((await stat(candidate)).isFile()) return candidate } catch { /* next */ } }
  return null
}
