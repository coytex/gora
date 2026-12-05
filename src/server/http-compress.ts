/**
 * Compression and `ETag` for the tRPC HTTP responses (fix wave 2026-12-02, diagnosis cause 1: the phone pulled megabytes of raw JSON
 * through a tunnel). The handler's reply is buffered and, when the client sent `Accept-Encoding`:
 *
 *  - answered with `Content-Encoding: br` or `gzip` (async, off the event loop) when it is a JSON body of at least `MIN_BYTES`;
 *  - for a successful GET also tagged with a weak `ETag` of the identity body; a request whose `If-None-Match` matches is
 *    answered `304` with no body, whatever the encoding.
 *
 * Not touched: streamed batches (`trpc-accept: application/jsonl`), event streams, WebSocket upgrades (they never pass here), HEAD, a reply
 * that already has a `Content-Encoding` or an explicit `Transfer-Encoding`, or a body under 1 KiB. `Vary: Accept-Encoding` is added whenever the encoding could differ.
 */
import { createHash } from "node:crypto"
import type { IncomingMessage, ServerResponse } from "node:http"
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib"

export const COMPRESS_MIN_BYTES = 1024
/**
 * The most a reply is buffered for compression / ETag. A reply that grows past it is flushed as it is (uncompressed, no ETag, no
 * Content-Length) and the rest streams through: a 50-170 MB transcript must not get one more copy in the heap, a synchronous
 * hash and a long brotli.
 */
export const COMPRESS_BUFFER_CAP_BYTES = 8 * 1024 * 1024

type Encoding = "br" | "gzip"

/** The best encoding the client accepts among those we serve (`br` preferred, then `gzip`); null when none or `identity` only. */
export function pickEncoding(header: string | string[] | undefined): Encoding | null {
  const value = Array.isArray(header) ? header.join(",") : header
  if (!value) return null
  const accepted = new Map<string, number>()
  for (const part of value.split(",")) {
    const [name, ...params] = part.trim().toLowerCase().split(";")
    if (!name) continue
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="))
    const weight = q ? Number(q.slice(2)) : 1
    accepted.set(name.trim(), Number.isFinite(weight) ? weight : 1)
  }
  const ok = (name: string) => (accepted.get(name) ?? (accepted.has("*") ? accepted.get("*")! : 0)) > 0
  if (ok("br")) return "br"
  if (ok("gzip") || ok("x-gzip")) return "gzip"
  return null
}

function compress(encoding: Encoding, body: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const done = (error: Error | null, out: Buffer) => (error ? reject(error) : resolve(out))
    if (encoding === "br") brotliCompress(body, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: body.length } }, done)
    else gzip(body, { level: 5 }, done)
  })
}

const etagOf = (body: Buffer): string => `W/"${createHash("sha1").update(body).digest("base64url").slice(0, 27)}"`

function matches(header: string | string[] | undefined, etag: string): boolean {
  const value = Array.isArray(header) ? header.join(",") : header
  if (!value) return false
  const weak = (tag: string) => tag.trim().replace(/^W\//, "")
  return value.split(",").some((tag) => tag.trim() === "*" || weak(tag) === weak(etag))
}

/**
 * Wrap `res` so the handler's reply goes through compression / ETag. Call before handing `res` to the tRPC handler.
 * The wrapper only intercepts `write`/`end`; status and headers set by the handler are read back from `res`.
 */
export function withHttpCompression(req: IncomingMessage, res: ServerResponse): void {
  if (req.method === "HEAD" || req.method === "OPTIONS") return
  // A streamed batch (`trpc-accept: application/jsonl`) must reach the client chunk by chunk: never buffered.
  if (String(req.headers["trpc-accept"] ?? "").toLowerCase().includes("jsonl")) return
  const encoding = pickEncoding(req.headers["accept-encoding"])
  const conditional = req.method === "GET" && req.headers["if-none-match"] !== undefined
  const wantEtag = req.method === "GET"
  if (!encoding && !conditional && !wantEtag) return

  const chunks: Buffer[] = []
  let buffered = 0
  const originalWrite = res.write.bind(res)
  const originalEnd = res.end.bind(res)
  let finished = false

  const toBuffer = (chunk: unknown, enc?: BufferEncoding): Buffer | null =>
    chunk === undefined || chunk === null ? null : Buffer.isBuffer(chunk) ? chunk : typeof chunk === "string" ? Buffer.from(chunk, enc) : Buffer.from(chunk as Uint8Array)

  res.write = ((chunk: unknown, enc?: unknown, cb?: unknown) => {
    const buf = toBuffer(chunk, typeof enc === "string" ? (enc as BufferEncoding) : undefined)
    const callback = typeof enc === "function" ? enc : typeof cb === "function" ? cb : null
    if (buf && buffered + buf.length > COMPRESS_BUFFER_CAP_BYTES) {
      // Over the cap: nothing was sent yet, so no header is wrong. Hand everything over and stream the rest untouched.
      res.write = originalWrite
      res.end = originalEnd
      const pending = Buffer.concat([...chunks, buf])
      chunks.length = 0
      buffered = 0
      return originalWrite(pending, callback as never)
    }
    if (buf) { chunks.push(buf); buffered += buf.length }
    if (callback) (callback as () => void)()
    return true
  }) as typeof res.write

  res.end = ((chunk?: unknown, enc?: unknown, cb?: unknown) => {
    if (finished) return res
    finished = true
    const buf = toBuffer(chunk, typeof enc === "string" ? (enc as BufferEncoding) : undefined)
    const callback = typeof chunk === "function" ? chunk : typeof enc === "function" ? enc : typeof cb === "function" ? cb : null
    if (buf && buffered + buf.length > COMPRESS_BUFFER_CAP_BYTES) {
      res.write = originalWrite
      res.end = originalEnd
      const pending = Buffer.concat([...chunks, buf])
      chunks.length = 0
      buffered = 0
      originalEnd(pending, callback as never)
      return res
    }
    if (buf) chunks.push(buf)
    const body = Buffer.concat(chunks)
    chunks.length = 0
    res.write = originalWrite
    res.end = originalEnd
    const contentType = String(res.getHeader("content-type") ?? "")
    const json = /\bjson\b/i.test(contentType)
    const already = res.getHeader("content-encoding") !== undefined || res.getHeader("transfer-encoding") !== undefined
    if (res.headersSent || !json || already || body.length === 0) {
      originalEnd(body, callback as never)
      return res
    }
    const ok = res.statusCode >= 200 && res.statusCode < 300
    if (encoding || wantEtag) res.setHeader("Vary", [String(res.getHeader("vary") ?? ""), "Accept-Encoding"].filter(Boolean).join(", "))
    let etag: string | null = null
    if (wantEtag && ok && res.statusCode === 200) {
      etag = etagOf(body)
      res.setHeader("ETag", etag)
      if (conditional && matches(req.headers["if-none-match"], etag)) {
        res.statusCode = 304
        res.removeHeader("content-length")
        res.removeHeader("content-type")
        originalEnd(undefined as never, callback as never)
        return res
      }
    }
    if (!encoding || body.length < COMPRESS_MIN_BYTES) {
      res.setHeader("Content-Length", String(body.length))
      originalEnd(body, callback as never)
      return res
    }
    compress(encoding, body).then(
      (out) => {
        if (res.destroyed || res.writableEnded) return
        res.setHeader("Content-Encoding", encoding)
        res.setHeader("Content-Length", String(out.length))
        originalEnd(out, callback as never)
      },
      () => {
        if (res.destroyed || res.writableEnded) return
        res.setHeader("Content-Length", String(body.length))
        originalEnd(body, callback as never)
      },
    )
    return res
  }) as typeof res.end
}
