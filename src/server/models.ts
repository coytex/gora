/**
 * `GET|HEAD /models/<file>` of the headless server: offline models the phone
 * downloads once (e.g. the Vosk wake-word model). Mounted after a device token
 * was accepted (agent tokens never reach reserved paths). Files live in
 * `modelsDir` (profile data); names are plain file names, no paths.
 * 200 / 206 `Content-Range` / 304 (ETag = sha256, cached per size+mtime) / 416 / 404.
 */
import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { lstat } from "node:fs/promises"
import type { IncomingMessage, ServerResponse } from "node:http"
import { join } from "node:path"
import { contentRangeHeader, parseRangeHeader, unsatisfiableRangeHeader } from "../main/lib/assets/range"
import type { ReservedPathHandler } from "./http"

export const MODELS_PREFIX = "/models"
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": String(Buffer.byteLength(payload)), "Cache-Control": "no-store", ...headers })
  res.end(payload)
}

const MIME: Record<string, string> = { ".zip": "application/zip", ".onnx": "application/octet-stream", ".tflite": "application/octet-stream", ".bin": "application/octet-stream", ".json": "application/json" }

export function createModelsHandler(options: { modelsDir: string; log?: (message: string) => void }): ReservedPathHandler {
  const log = options.log ?? ((message: string) => console.log(message))
  const hashes = new Map<string, { stamp: string; sha256: string }>()

  async function sha256Of(path: string, stamp: string): Promise<string> {
    const cached = hashes.get(path)
    if (cached?.stamp === stamp) return cached.sha256
    const hash = createHash("sha256")
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
    const sha256 = hash.digest("hex")
    hashes.set(path, { stamp, sha256 })
    return sha256
  }

  return async (req: IncomingMessage, res: ServerResponse, pathname: string) => {
    if (req.method !== "GET" && req.method !== "HEAD") { sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET, HEAD" }); return }
    let name: string
    try { name = decodeURIComponent(pathname.slice(MODELS_PREFIX.length + 1)) } catch { sendJson(res, 404, { error: "not_found" }); return }
    if (!NAME.test(name) || name.includes("..")) { sendJson(res, 404, { error: "not_found" }); return }
    const path = join(options.modelsDir, name)
    const info = await lstat(path).catch(() => null)
    if (!info?.isFile()) { sendJson(res, 404, { error: "not_found" }); return }
    const sha256 = await sha256Of(path, `${info.size}:${info.mtimeMs}`)
    const etag = `"${sha256}"`
    const ext = name.slice(name.lastIndexOf(".")).toLowerCase()
    const headers: Record<string, string> = {
      "Content-Type": MIME[ext] ?? "application/octet-stream", "Accept-Ranges": "bytes", ETag: etag, "X-Content-SHA256": sha256,
      "Cache-Control": "private, max-age=86400", "Content-Disposition": `attachment; filename="${name}"`, "X-Content-Type-Options": "nosniff",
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
    stream.on("error", (error) => { log(`[server] model stream failed: ${error.message}`); res.destroy(error) })
    res.on("close", () => stream.destroy())
    stream.pipe(res)
  }
}
