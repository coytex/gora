#!/usr/bin/env node
/**
 * Serve the web build (out/web) and proxy the gora-server paths to a server, with no change on the server.
 * The browser sees ONE origin (this one), so there is no CORS; the server stays on its own port (loopback).
 *
 *   node scripts/serve-web.mjs                      # :5180 -> GORA_WEB_SERVER (default http://127.0.0.1:4830, the QA server)
 *   GORA_WEB_SERVER=http://127.0.0.1:4830 GORA_WEB_PORT=5181 node scripts/serve-web.mjs
 *
 * Reach it from a Mac through an SSH tunnel:  ssh -L 5180:127.0.0.1:5180 root@<server>  then http://127.0.0.1:5180/
 * Never point it at the live gora-server; it adds nothing a browser could not do with a device token anyway.
 */
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs"
import { createServer, request } from "node:http"
import { connect } from "node:net"
import { dirname, extname, join, normalize, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const dist = resolve(process.env.GORA_WEB_DIST ?? join(root, "out", "web"))
const upstream = new URL(process.env.GORA_WEB_SERVER ?? "http://127.0.0.1:4830")
const port = Number(process.env.GORA_WEB_PORT ?? 5180)
const host = process.env.GORA_WEB_HOST ?? "127.0.0.1"
const PROXIED = ["/trpc", "/bootstrap", "/health", "/assets", "/uploads", "/files", "/models", "/updates", "/vault-objects", "/preview", "/tickets", "/voice", "/executor"]
// "/web/" is the server's browser login (cookie mode); "/web-assets/" is this bundle, so it is matched with the slash.
const isProxied = (path) => path.startsWith("/web/") || PROXIED.some((prefix) => path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}-`))

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf",
  ".wasm": "application/wasm", ".map": "application/json", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json", ".txt": "text/plain",
}

const compressedCache = new Map()

/** Compressed copy of a file, computed once per (file, mtime, encoding): brotli at a speed a dev server can afford. */
function compressed(file, encoding, mtimeMs, done) {
  const key = `${file}:${mtimeMs}:${encoding}`
  const hit = compressedCache.get(key)
  if (hit) return done(null, hit)
  const source = readFileSync(file)
  const callback = (error, buffer) => {
    if (!error) compressedCache.set(key, buffer)
    done(error, buffer)
  }
  if (encoding === "br") brotliCompress(source, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 } }, callback)
  else gzip(source, callback)
}

function serveStatic(req, res, pathname) {
  let decoded
  try { decoded = decodeURIComponent(pathname) } catch { return void res.writeHead(400).end() }
  let file = normalize(join(dist, decoded))
  if (file !== dist && !file.startsWith(dist + sep)) return void res.writeHead(403).end()
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(dist, "index.html")
  const stat = statSync(file)
  const type = TYPES[extname(file)] ?? "application/octet-stream"
  const headers = { "content-type": type, "cache-control": /(^|[\\/])(index\.html|sw\.js|manifest\.webmanifest|bundle-report\.json)$/.test(file) ? "no-cache" : "public, max-age=31536000, immutable" }
  const accept = String(req.headers["accept-encoding"] ?? "")
  const compressible = /^(text|application\/(javascript|json)|image\/svg)/.test(type) || type.startsWith("text/javascript")
  const encoding = compressible ? (accept.includes("br") ? "br" : accept.includes("gzip") ? "gzip" : null) : null
  if (!encoding) {
    res.writeHead(200, { ...headers, "content-length": stat.size })
    return void createReadStream(file).pipe(res)
  }
  compressed(file, encoding, stat.mtimeMs, (error, buffer) => {
    if (error) return void res.writeHead(500).end()
    res.writeHead(200, { ...headers, "content-encoding": encoding, "content-length": buffer.length })
    res.end(buffer)
  })
}

const server = createServer((req, res) => {
  const pathname = new URL(req.url ?? "/", "http://x").pathname
  if (!isProxied(pathname)) return serveStatic(req, res, pathname)
  const proxied = request(
    { host: upstream.hostname, port: upstream.port, method: req.method, path: req.url, headers: { ...req.headers, host: upstream.host } },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers)
      answer.pipe(res)
    },
  )
  proxied.on("error", () => { if (!res.headersSent) res.writeHead(502, { "content-type": "application/json" }); res.end('{"error":"server_unreachable"}') })
  req.pipe(proxied)
})

server.on("upgrade", (req, socket, head) => {
  const pathname = new URL(req.url ?? "/", "http://x").pathname
  if (!isProxied(pathname)) return void socket.destroy()
  const upstreamSocket = connect(Number(upstream.port), upstream.hostname, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`]
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i].toLowerCase() === "host" ? upstream.host : req.rawHeaders[i + 1]}`)
    }
    upstreamSocket.write(`${lines.join("\r\n")}\r\n\r\n`)
    if (head?.length) upstreamSocket.write(head)
    upstreamSocket.pipe(socket)
    socket.pipe(upstreamSocket)
  })
  const close = () => { socket.destroy(); upstreamSocket.destroy() }
  upstreamSocket.on("error", close)
  socket.on("error", close)
  socket.on("close", () => upstreamSocket.destroy())
})

server.listen(port, host, () => console.log(`[serve-web] ${dist} on http://${host}:${port}  ->  ${upstream.href}`))
