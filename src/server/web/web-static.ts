/**
 * Static hosting of the built web app (vite.web.config.ts, out/web): `/app/*` plus `/web-assets/*` (the bundle's absolute
 * asset path), same origin as the API so no CORS exists. Hashed files are cached for a year, everything else is
 * revalidated, index.html is never cached and carries the Content-Security-Policy; unknown extension-less paths under
 * /app fall back to index.html (the app routes itself).
 */
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import { createHash } from "node:crypto"
import { extname, join, normalize, resolve, sep } from "node:path"
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib"

export const WEB_APP_PREFIX = "/app"
export const WEB_BUNDLE_PREFIX = "/web-assets"

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf",
  ".wasm": "application/wasm", ".map": "application/json", ".txt": "text/plain; charset=utf-8", ".mp3": "audio/mpeg", ".onnx": "application/octet-stream",
}

const compressedCache = new Map<string, Buffer>()

export interface StaticServerOptions {
  root: string
  /** Extra Content-Security-Policy `connect-src` entries for this request (the page's own ws/wss origin). */
  connectSources?: (req: IncomingMessage) => string[]
  /** Extra headers on every static answer (HSTS). */
  extraHeaders?: (req: IncomingMessage) => Record<string, string>
}

/** `<script>` bodies of a page that have no `src`: their sha256 goes into the CSP, so no 'unsafe-inline' is needed for scripts. */
export function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = []
  const pattern = /<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi
  for (const match of html.matchAll(pattern)) {
    if (!match[2]) continue
    hashes.push(`'sha256-${createHash("sha256").update(match[2], "utf8").digest("base64")}'`)
  }
  return hashes
}

export function buildCsp(options: { scriptHashes: string[]; connectSources: string[] }): string {
  const connect = ["'self'", ...options.connectSources].join(" ")
  return [
    "default-src 'self'",
    `script-src 'self' 'wasm-unsafe-eval' ${options.scriptHashes.join(" ")}`.trim(),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob: data:",
    "font-src 'self' data:",
    `connect-src ${connect} blob: data:`,
    "worker-src 'self' blob:",
    // Previews and agent pages open in iframes; they are sandboxed by their own response headers, not trusted by this policy.
    "frame-src 'self' blob: data:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ")
}

export function createStaticServer(options: StaticServerOptions) {
  const root = resolve(options.root)
  let indexCache: { mtimeMs: number; html: Buffer; hashes: string[] } | null = null

  const loadIndex = (): { html: Buffer; hashes: string[] } | null => {
    const file = join(root, "index.html")
    if (!existsSync(file)) return null
    const stat = statSync(file)
    if (!indexCache || indexCache.mtimeMs !== stat.mtimeMs) {
      const html = readFileSync(file)
      indexCache = { mtimeMs: stat.mtimeMs, html, hashes: inlineScriptHashes(html.toString("utf8")) }
    }
    return indexCache
  }

  /** The file a URL path stands for, `"index"` for the SPA shell, null for 404, "bad" for a hostile path. */
  const resolveFile = (pathname: string): string | "index" | null | "bad" => {
    let relative: string
    if (pathname === WEB_APP_PREFIX || pathname === `${WEB_APP_PREFIX}/`) return "index"
    if (pathname.startsWith(`${WEB_APP_PREFIX}/`)) relative = pathname.slice(WEB_APP_PREFIX.length + 1)
    else if (pathname.startsWith(`${WEB_BUNDLE_PREFIX}/`)) relative = pathname.slice(1)
    else return null
    let decoded: string
    try {
      decoded = decodeURIComponent(relative)
    } catch {
      return "bad"
    }
    if (decoded.includes("\0") || decoded.split("/").some((segment) => segment === "..")) return "bad"
    const file = normalize(join(root, decoded))
    if (file !== root && !file.startsWith(root + sep)) return "bad"
    if (existsSync(file) && statSync(file).isFile()) return file
    // Missing file: an extension-less path under /app is an app route, anything else is a real 404.
    if (pathname.startsWith(`${WEB_APP_PREFIX}/`) && !extname(decoded)) return "index"
    return null
  }

  const send = (req: IncomingMessage, res: ServerResponse, status: number, headers: Record<string, string | number>, body: Buffer | null, stream?: string): void => {
    res.writeHead(status, headers)
    if (req.method === "HEAD") return void res.end()
    if (stream) return void createReadStream(stream).pipe(res)
    res.end(body)
  }

  /** Answers GET/HEAD of /app/* and /web-assets/*; returns false when the path is not ours. */
  return function serve(req: IncomingMessage, res: ServerResponse, pathname: string): boolean {
    if (!(pathname === WEB_APP_PREFIX || pathname.startsWith(`${WEB_APP_PREFIX}/`) || pathname.startsWith(`${WEB_BUNDLE_PREFIX}/`))) return false
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD", "Content-Type": "application/json; charset=utf-8" }).end('{"error":"method_not_allowed"}')
      return true
    }
    if (pathname === WEB_APP_PREFIX) {
      res.writeHead(308, { Location: `${WEB_APP_PREFIX}/`, "Cache-Control": "no-store" }).end()
      return true
    }
    const found = resolveFile(pathname)
    if (found === "bad") {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" }).end('{"error":"bad_request"}')
      return true
    }
    const baseHeaders: Record<string, string> = {
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Permissions-Policy": "camera=(), geolocation=(), payment=(), usb=()",
      ...(options.extraHeaders?.(req) ?? {}),
    }
    if (found === "index") {
      const index = loadIndex()
      if (!index) {
        res.writeHead(503, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }).end('{"error":"web_not_built"}')
        return true
      }
      const csp = buildCsp({ scriptHashes: index.hashes, connectSources: options.connectSources?.(req) ?? [] })
      send(req, res, 200, { ...baseHeaders, "Content-Type": TYPES[".html"]!, "Content-Length": index.html.length, "Cache-Control": "no-cache", "Content-Security-Policy": csp, "X-Frame-Options": "DENY" }, index.html)
      return true
    }
    if (found === null) {
      res.writeHead(404, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }).end('{"error":"not_found"}')
      return true
    }
    const stat = statSync(found)
    const type = TYPES[extname(found).toLowerCase()] ?? "application/octet-stream"
    const hashed = pathname.startsWith(`${WEB_BUNDLE_PREFIX}/`) || found.includes(`${sep}web-assets${sep}`)
    const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`
    const headers: Record<string, string | number> = {
      ...baseHeaders,
      "Content-Type": type,
      "Cache-Control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
      ETag: etag,
      Vary: "Accept-Encoding",
    }
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, headers).end()
      return true
    }
    const accept = String(req.headers["accept-encoding"] ?? "")
    const compressible = /^(text\/|application\/(json|manifest\+json|javascript)|image\/svg)/.test(type)
    const encoding = compressible && stat.size > 512 ? (/\bbr\b/.test(accept) ? "br" : /\bgzip\b/.test(accept) ? "gzip" : null) : null
    if (!encoding) {
      send(req, res, 200, { ...headers, "Content-Length": stat.size }, null, found)
      return true
    }
    const key = `${found}:${stat.mtimeMs}:${encoding}`
    const cached = compressedCache.get(key)
    const finish = (buffer: Buffer): void => send(req, res, 200, { ...headers, "Content-Encoding": encoding, "Content-Length": buffer.length }, buffer)
    if (cached) {
      finish(cached)
      return true
    }
    const source = readFileSync(found)
    const done = (error: Error | null, buffer: Buffer): void => {
      if (error) {
        res.writeHead(500).end()
        return
      }
      if (compressedCache.size > 400) compressedCache.clear()
      compressedCache.set(key, buffer)
      finish(buffer)
    }
    if (encoding === "br") brotliCompress(source, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 } }, done)
    else gzip(source, done)
    return true
  }
}
