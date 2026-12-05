/**
 * `GET|HEAD /updates/<product>/<channel>/<version>-<build>/<file>` of the headless
 * server: the release artifacts and signed manifests clients download.
 * Mounted after a device token was accepted (any role: `core` read), so the
 * token is the only gate. Only files of a complete release whose signature
 * verifies are served: the artifact its manifest names, `manifest.json`,
 * `manifest.sig` and `SHA256`; anything else is 404. Range (206/416), ETag =
 * sha256, 304, so an interrupted download resumes.
 *
 * The release store is writable by the server's own user, so a file's size and
 * name prove nothing: every served file is hashed once per (path, size, mtime,
 * inode) and an artifact whose bytes no longer match its signed manifest is
 * answered 404 instead of being sent to every client to fail there.
 */
import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { lstat } from "node:fs/promises"
import type { IncomingMessage, ServerResponse } from "node:http"
import { join } from "node:path"
import { contentRangeHeader, parseRangeHeader, unsatisfiableRangeHeader } from "../main/lib/assets/range"
import { isReleaseChannel, isReleaseProduct } from "../main/lib/updates/manifest"
import { loadRelease, parseReleaseDirName, serverPublicKeys } from "../main/lib/updates/store"
import type { ReservedPathHandler } from "./http"

export const UPDATES_PREFIX = "/updates"

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": String(Buffer.byteLength(payload)), "Cache-Control": "no-store", ...headers })
  res.end(payload)
}

export function createUpdatesHandler(options: { root: string | null; log?: (message: string) => void; env?: NodeJS.ProcessEnv; publicKeys?: readonly string[] }): ReservedPathHandler {
  const log = options.log ?? ((message: string) => console.log(message))
  const hashes = new Map<string, { stamp: string; sha256: string }>()
  const hashing = new Map<string, Promise<string | null>>()
  const stampOf = (info: { size: number; mtimeMs: number; ino: number }) => `${info.size}:${info.mtimeMs}:${info.ino}`

  /** SHA-256 of the file as it is now (cached while it is unchanged); null when it changed while being read. */
  async function sha256Of(path: string, info: { size: number; mtimeMs: number; ino: number }): Promise<string | null> {
    const stamp = stampOf(info)
    const cached = hashes.get(path)
    if (cached?.stamp === stamp) return cached.sha256
    const key = `${path}\0${stamp}`
    const running = hashing.get(key)
    if (running) return running
    const job = (async () => {
      const hash = createHash("sha256")
      for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
      const after = await lstat(path).catch(() => null)
      if (!after?.isFile() || stampOf(after) !== stamp) return null
      const sha256 = hash.digest("hex")
      hashes.set(path, { stamp, sha256 })
      return sha256
    })().finally(() => { hashing.delete(key) })
    hashing.set(key, job)
    return job
  }

  return async (req: IncomingMessage, res: ServerResponse, pathname: string) => {
    if (req.method !== "GET" && req.method !== "HEAD") { sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET, HEAD" }); return }
    const root = options.root
    if (!root) { sendJson(res, 404, { error: "not_found" }); return }
    let parts: string[]
    try { parts = pathname.slice(UPDATES_PREFIX.length + 1).split("/").map(decodeURIComponent) } catch { sendJson(res, 404, { error: "not_found" }); return }
    const [product, channel, dirName, file, ...rest] = parts
    if (rest.length > 0 || !isReleaseProduct(product) || !isReleaseChannel(channel) || !dirName || !file) { sendJson(res, 404, { error: "not_found" }); return }
    const id = parseReleaseDirName(dirName)
    if (!id) { sendJson(res, 404, { error: "not_found" }); return }
    const keys = options.publicKeys ?? serverPublicKeys(options.env)
    const release = keys.length > 0 ? loadRelease(root, product, channel, id.version, id.build, keys) : null
    if (!release?.verified) { sendJson(res, 404, { error: "not_found" }); return }
    const allowed = new Set([release.manifest.artifact, "manifest.json", "manifest.sig", "SHA256"])
    if (!allowed.has(file)) { sendJson(res, 404, { error: "not_found" }); return }
    const path = join(release.dir, file)
    const info = await lstat(path).catch(() => null)
    if (!info?.isFile()) { sendJson(res, 404, { error: "not_found" }); return }
    if (file === release.manifest.artifact && info.size !== release.manifest.size) { sendJson(res, 404, { error: "not_found" }); return }
    const sha256 = await sha256Of(path, info).catch(() => null)
    if (!sha256) { sendJson(res, 404, { error: "not_found" }); return }
    if (file === release.manifest.artifact && sha256 !== release.manifest.sha256) {
      log(`[server] update artifact ${release.manifest.product}/${release.manifest.channel}/${dirName}/${file} does not match its signed manifest; not serving it`)
      sendJson(res, 404, { error: "not_found" })
      return
    }
    const etag = `"${sha256}"`
    const type = file.endsWith(".json") ? "application/json" : file === "manifest.sig" || file === "SHA256" ? "text/plain; charset=utf-8" : "application/octet-stream"
    const headers: Record<string, string> = {
      "Content-Type": type, "Accept-Ranges": "bytes", ETag: etag, "X-Content-SHA256": sha256,
      "Cache-Control": "private, no-cache", "Content-Disposition": `attachment; filename="${file}"`, "X-Content-Type-Options": "nosniff",
    }
    const inm = req.headers["if-none-match"]
    if (inm && String(inm).split(",").map((t) => t.trim()).some((t) => t === etag || t === "*")) { res.writeHead(304, { ETag: etag }); res.end(); return }
    const range = parseRangeHeader(req.headers.range, info.size)
    if (range.kind === "unsatisfiable") { res.writeHead(416, { ...headers, "Content-Range": unsatisfiableRangeHeader(info.size), "Content-Length": "0" }); res.end(); return }
    const start = range.kind === "range" ? range.start : 0
    const end = range.kind === "range" ? range.end : info.size - 1
    const length = info.size === 0 ? 0 : end - start + 1
    headers["Content-Length"] = String(length)
    if (range.kind === "range") headers["Content-Range"] = contentRangeHeader(start, end, info.size)
    res.writeHead(range.kind === "range" ? 206 : 200, headers)
    if (req.method === "HEAD" || length === 0) { res.end(); return }
    const stream = createReadStream(path, { start, end })
    stream.on("error", (error) => { log(`[server] update stream failed: ${error.message}`); res.destroy(error) })
    res.on("close", () => stream.destroy())
    stream.pipe(res)
  }
}
