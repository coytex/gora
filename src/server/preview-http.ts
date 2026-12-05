/**
 * `/preview/<port>/<path>`: HTTP and WebSocket proxy to a project's dev server
 * on this machine's loopback (src/shared/preview-proxy.ts has the overview).
 *
 * The transport (./http.ts) has already accepted the device token and the
 * role's rule for `/preview` (projects area) before either function here runs.
 * Then:
 *   - the port must be a project port (`decide`, src/main/lib/preview): never
 *     4820, SSH, databases, model services or anything the Gora server itself
 *     listens on; refusals are 403 with `PREVIEW_STATUS_REFUSED`;
 *   - the request goes to 127.0.0.1:<port> (or ::1) with `Host` and `Origin`
 *     set to `localhost:<port>`, so dev servers that check them (Next's
 *     cross-origin dev guard, Vite's allowed hosts) see a local browser; the
 *     device token and Gora's own headers are removed;
 *   - responses keep their status, body and headers except hop-by-hop ones;
 *     `Location` pointing at the dev server itself becomes a path and
 *     `Set-Cookie` loses its `Domain`. In prefix mode (no `PREVIEW_MODE_ROOT`
 *     header) paths, cookie paths and root-relative HTML links move under
 *     `/preview/<port>/`;
 *   - WebSocket upgrades (Next/Vite HMR) are a byte pipe after the rewritten
 *     upgrade request, so any subprotocol works.
 * Nothing listens on the port: 502 with `PREVIEW_STATUS_UNAVAILABLE`.
 */
import { Agent, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http"
import { connect, isIP } from "node:net"
import { networkInterfaces } from "node:os"
import type { Duplex } from "node:stream"
import { createGzip, gzip } from "node:zlib"
import {
  PREVIEW_MODE_HEADER,
  PREVIEW_MODE_ROOT,
  PREVIEW_SITE_AUTHORIZATION_HEADER,
  PREVIEW_STATUS_REFUSED,
  PREVIEW_STATUS_UNAVAILABLE,
  parsePreviewPath,
} from "../shared/preview-proxy"
import type { PreviewPortDecision } from "../main/lib/preview/preview-ports"
import { PREVIEW_TICKET_PREFIX, previewMountOf } from "./web-tickets"

export type PreviewMode = "root" | "prefix"

export interface PreviewHttpDeps {
  decide: (port: number) => Promise<PreviewPortDecision>
  /**
   * May this member open a port that belongs to `projectId` (null: no project known)? Called only for members
   * below owner; without it nothing is refused. The port's project must be one shared with them.
   */
  memberMay?: (memberId: string, projectId: string | null) => boolean
  /** Host names that mean "this machine" in a `Location` (default: localhost aliases plus this machine's own addresses). */
  selfHosts?: () => readonly string[]
  /** Largest HTML body rewritten in prefix mode (default 4 MiB); bigger pages pass through unchanged. */
  maxRewriteBytes?: number
  log?: (message: string) => void
}

/** Who opens the port: a team member below owner is limited to the projects shared with them. */
export interface PreviewCaller {
  permissions?: { memberId?: string }
}

export interface PreviewHandler {
  http: (req: IncomingMessage, res: ServerResponse, pathname: string, caller?: PreviewCaller) => Promise<void>
  /** A WebSocket upgrade on `/preview/<port>/...`; resolves once the pipe is set up or the socket was refused. */
  upgrade: (req: IncomingMessage, socket: Duplex, head: Buffer, caller?: PreviewCaller) => Promise<void>
  close: () => void
}

/** Text worth compressing on the way to the device: scripts, styles, pages, JSON, SVG, source maps. */
const COMPRESSIBLE_TYPE = /^(text\/(?!event-stream)|application\/(?:javascript|x-javascript|json|manifest\+json|ld\+json|xml|wasm)|image\/svg\+xml)/i
/** Smaller bodies are not worth it. */
const MIN_COMPRESS_BYTES = 1024
/** Fast level: the server spends a little CPU, the phone gets ~5x fewer bytes. */
const GZIP_LEVEL = 5

/** The client takes gzip (`Accept-Encoding: gzip` or `*`, not with q=0). */
export function acceptsGzip(value: string | string[] | undefined): boolean {
  const text = Array.isArray(value) ? value.join(",") : (value ?? "")
  return text.split(",").some((part) => {
    const [name, ...params] = part.trim().toLowerCase().split(";")
    if (name !== "gzip" && name !== "*") return false
    const q = params.map((param) => param.trim()).find((param) => param.startsWith("q="))
    return q === undefined || Number(q.slice(2)) > 0
  })
}

/**
 * Whether the proxy gzips this response: a plain (unencoded) text body of a request that is not HEAD, with a status
 * that carries a whole body, for a client that accepts gzip. Dev servers (Vite, webpack) send everything raw; over the
 * phone's network that is the difference between seconds and a minute.
 */
export function shouldGzip(input: { method?: string; acceptEncoding: string | string[] | undefined; status: number; headers: IncomingHttpHeaders }): boolean {
  if (input.method === "HEAD") return false
  if (input.status < 200 || input.status === 204 || input.status === 206 || input.status === 304) return false
  const encoding = String(input.headers["content-encoding"] ?? "identity").trim().toLowerCase()
  if (encoding !== "identity" && encoding !== "") return false
  if (!COMPRESSIBLE_TYPE.test(String(input.headers["content-type"] ?? ""))) return false
  if (/no-transform/i.test(String(input.headers["cache-control"] ?? ""))) return false
  const length = input.headers["content-length"]
  if (length !== undefined && Number(length) < MIN_COMPRESS_BYTES) return false
  return acceptsGzip(input.acceptEncoding)
}

/** Headers of a response the proxy gzips: no length (it changes), the encoding, Vary, and a weak ETag. */
function gzipHeaders(headers: Record<string, string | string[]>): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (name === "content-length" || name === "content-encoding") continue
    if (name === "etag" && typeof value === "string" && !value.startsWith("W/")) out[name] = `W/${value}`
    else out[name] = value
  }
  out["content-encoding"] = "gzip"
  const vary = typeof headers.vary === "string" ? headers.vary : ""
  out.vary = vary ? (/accept-encoding/i.test(vary) ? vary : `${vary}, Accept-Encoding`) : "Accept-Encoding"
  return out
}

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
])

/** Never forwarded to the dev server: the device token (Authorization and the session cookie), Gora's own headers, a proxy's forwarding headers. */
function isGoraRequestHeader(name: string): boolean {
  return name === "authorization" || name.startsWith("x-gora-") || name === "forwarded" || name.startsWith("x-forwarded-") || name === "x-real-ip"
}

export function localhostAliases(): string[] {
  const own: string[] = []
  try {
    for (const addresses of Object.values(networkInterfaces())) {
      for (const address of addresses ?? []) own.push(address.address)
    }
  } catch {
    /* no interfaces */
  }
  return ["localhost", "127.0.0.1", "0.0.0.0", "::1", "::", ...own]
}

function bareHost(hostname: string): string {
  const lower = hostname.toLowerCase()
  return lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower
}

function isSelfHost(hostname: string, selfHosts: readonly string[]): boolean {
  const host = bareHost(hostname)
  if (host.endsWith(".localhost")) return true
  if (isIP(host) === 4 && host.startsWith("127.")) return true
  return selfHosts.some((candidate) => bareHost(candidate) === host)
}

/** Where the page of a prefix-mode preview lives: `/preview/<port>`, or a ticket mount (`/preview-t/<ticket>/<port>`, ./web-tickets.ts). */
const defaultMount = (port: number): string => `/preview/${port}`

function prefixed(port: number, path: string, mode: PreviewMode, mount = defaultMount(port)): string {
  return mode === "prefix" ? `${mount}${path}` : path
}

/**
 * `Location` of a dev-server response, for the client's origin: an absolute URL
 * pointing at the dev server itself becomes a path; a root-relative path moves
 * under the prefix in prefix mode; anything else (another site, a relative
 * path) is unchanged.
 */
export function rewriteLocation(value: string, port: number, mode: PreviewMode, selfHosts: readonly string[] = localhostAliases(), mount = defaultMount(port)): string {
  const trimmed = value.trim()
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith("//")) {
    let url: URL
    try {
      url = new URL(trimmed, `http://localhost:${port}/`)
    } catch {
      return value
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return value
    const urlPort = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80
    if (urlPort !== port || !isSelfHost(url.hostname, selfHosts)) return value
    return prefixed(port, `${url.pathname}${url.search}${url.hash}`, mode, mount)
  }
  if (trimmed.startsWith("/")) return prefixed(port, trimmed, mode, mount)
  return value
}

/** `Set-Cookie` for the client's origin: no `Domain`; in prefix mode the path moves under the prefix. */
export function rewriteSetCookie(value: string, port: number, mode: PreviewMode, mount = defaultMount(port)): string {
  const parts = value.split(";")
  const out: string[] = [parts[0]!]
  let hasPath = false
  for (const raw of parts.slice(1)) {
    const attribute = raw.trim()
    const name = attribute.split("=")[0]!.trim().toLowerCase()
    if (name === "domain") continue
    if (name === "path") {
      hasPath = true
      if (mode === "prefix") {
        const path = attribute.slice(attribute.indexOf("=") + 1).trim() || "/"
        out.push(` Path=${prefixed(port, path.startsWith("/") ? path : `/${path}`, mode, mount)}`)
        continue
      }
    }
    out.push(` ${attribute}`)
  }
  if (mode === "prefix" && !hasPath) out.push(` Path=${mount}/`)
  return out.join(";")
}

/** Root-relative `src`/`href`/`action`/`poster` attributes of an HTML page, under the prefix (prefix mode only). */
export function rewriteHtml(html: string, port: number, mount = defaultMount(port)): string {
  return html.replace(/(\s(?:src|href|action|poster)\s*=\s*["'])\/(?![/\\])/gi, `$1${mount}/`)
}

/** Request headers for the dev server (HTTP, or the upgrade request when `upgrade`). */
export function upstreamRequestHeaders(headers: IncomingHttpHeaders, port: number, mode: PreviewMode, upgrade = false, mount = defaultMount(port)): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || name === "host" || isGoraRequestHeader(name)) continue
    if (name === "cookie") {
      // The dev server's own cookies pass; Gora's session cookie never does.
      const kept = (Array.isArray(value) ? value.join("; ") : value).split(";").map((pair) => pair.trim()).filter((pair) => pair && !/^__(Host|Secure)-gora_/i.test(pair))
      if (kept.length > 0) out.cookie = kept.join("; ")
      continue
    }
    if (HOP_BY_HOP.has(name) && !(upgrade && (name === "upgrade" || name === "connection"))) continue
    out[name] = value
  }
  // The page's own Authorization travels in a Gora header (the device token holds Authorization on this hop).
  const siteAuthorization = headers[PREVIEW_SITE_AUTHORIZATION_HEADER]
  if (typeof siteAuthorization === "string" && siteAuthorization) out.authorization = siteAuthorization
  const self = `localhost:${port}`
  out.host = self
  const origin = typeof headers.origin === "string" ? headers.origin : undefined
  if (origin && origin !== "null") out.origin = `http://${self}`
  const referer = typeof headers.referer === "string" ? headers.referer : undefined
  if (referer) {
    try {
      const url = new URL(referer)
      const path = mode === "prefix" && url.pathname.startsWith(`${mount}/`) ? url.pathname.slice(mount.length) : url.pathname
      out.referer = `http://${self}${path}${url.search}`
    } catch {
      delete out.referer
    }
  }
  if (upgrade) {
    out.connection = "Upgrade"
    out.upgrade = typeof headers.upgrade === "string" ? headers.upgrade : "websocket"
  } else if (mode === "prefix") {
    // HTML is rewritten in prefix mode: ask for it uncompressed.
    out["accept-encoding"] = "identity"
  }
  return out
}

/**
 * Prefix mode is the browser's way in (the desktop and phone proxies ask for root mode on an origin of their own): the dev
 * server's page then lives on Gora's own origin, next to the session of whoever is signed in. So every prefix-mode response
 * is sandboxed by the server itself (an opaque origin: no Gora storage or cookies, whether the page sits in the preview
 * frame or someone opens its address in a tab) and sends no referrer (the ticket in the path stays out of other sites' logs).
 */
export const PREVIEW_SANDBOX_CSP = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock allow-presentation"

function responseHeaders(headers: IncomingHttpHeaders, port: number, mode: PreviewMode, selfHosts: readonly string[], mount = defaultMount(port)): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || HOP_BY_HOP.has(name)) continue
    if (name === "location" && typeof value === "string") out[name] = rewriteLocation(value, port, mode, selfHosts, mount)
    else if (name === "content-location" && typeof value === "string") out[name] = rewriteLocation(value, port, mode, selfHosts, mount)
    else if (name === "set-cookie") {
      // A dev server never sets or clears Gora's own session cookies (logout / session fixation in root mode).
      const cookies = (Array.isArray(value) ? value : [value]).filter((cookie) => !/^\s*__(Host|Secure)-gora_/i.test(cookie))
      if (cookies.length > 0) out[name] = cookies.map((cookie) => rewriteSetCookie(cookie, port, mode, mount))
    }
    else out[name] = value
  }
  if (mode === "prefix") {
    // The page's own policy stays; the sandbox is one more policy, and the browser applies all of them.
    const own = out["content-security-policy"]
    out["content-security-policy"] = [...(Array.isArray(own) ? own : own ? [own] : []), PREVIEW_SANDBOX_CSP]
    out["referrer-policy"] = "no-referrer"
    if (mount.startsWith(`${PREVIEW_TICKET_PREFIX}/`)) {
      // A sandboxed frame has an opaque origin, so its module scripts and fetches to its own mount are cross-origin. The
      // ticket in the path is the capability; no credentials ride along, so a wildcard gives away nothing more.
      for (const name of Object.keys(out)) if (name.startsWith("access-control-")) Reflect.deleteProperty(out, name)
      out["access-control-allow-origin"] = "*"
    }
  }
  return out
}

function modeOf(req: IncomingMessage): PreviewMode {
  const value = req.headers[PREVIEW_MODE_HEADER]
  return (Array.isArray(value) ? value[0] : value)?.trim().toLowerCase() === PREVIEW_MODE_ROOT ? "root" : "prefix"
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!)
}

function sendPage(res: ServerResponse, status: number, statusText: string, code: string, message: string): void {
  const body = `<!doctype html><meta charset="utf-8"><title>${escapeHtml(statusText)}</title><body style="font:14px system-ui;padding:24px;color:#555"><p>${escapeHtml(message)}</p></body>`
  res.writeHead(status, statusText, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(body)),
    "Cache-Control": "no-store",
    "X-Gora-Preview-Error": code,
  })
  res.end(body)
}

function rejectSocket(socket: Duplex, status: number, statusText: string, code: string): void {
  try {
    socket.end([`HTTP/1.1 ${status} ${statusText}`, "Connection: close", "Content-Length: 0", `X-Gora-Preview-Error: ${code}`, "", ""].join("\r\n"))
  } catch {
    /* already gone */
  }
  socket.destroy()
}

/** Upstream path and query for a `/preview/<port>/...` request, or a redirect target for `/preview/<port>`. */
function target(req: IncomingMessage, pathname: string): { port: number; path: string } | { port: number; redirect: string } | null {
  const mount = previewMountOf(req)
  const parsed = parsePreviewPath(pathname)
  if (!parsed) return null
  let search = ""
  try {
    search = new URL(req.url ?? "/", "http://localhost").search
  } catch {
    return null
  }
  if (parsed.rest === null) return { port: parsed.port, redirect: `${mount ?? defaultMount(parsed.port)}/${search}` }
  return { port: parsed.port, path: `${parsed.rest}${search}` }
}

export function createPreviewHandler(deps: PreviewHttpDeps): PreviewHandler {
  const log = deps.log ?? ((message: string) => console.warn(message))
  const selfHosts = () => deps.selfHosts?.() ?? localhostAliases()
  const maxRewrite = deps.maxRewriteBytes ?? 4 * 1024 * 1024
  const agent = new Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 10_000 })

  const memberAllowed = (decision: { projectId?: string | null }, caller: PreviewCaller | undefined): boolean => {
    const memberId = caller?.permissions?.memberId
    if (!memberId || !deps.memberMay) return true
    return deps.memberMay(memberId, decision.projectId ?? null)
  }

  const http: PreviewHandler["http"] = async (req, res, pathname, caller) => {
    const where = target(req, pathname)
    if (!where) {
      sendPage(res, 404, "Not Found", "not_found", "Not found")
      return
    }
    if ("redirect" in where) {
      res.writeHead(308, { Location: where.redirect, "Content-Length": "0", "Cache-Control": "no-store" })
      res.end()
      return
    }
    const decision = await deps.decide(where.port)
    if (decision.allowed && !memberAllowed(decision, caller)) {
      sendPage(res, 403, PREVIEW_STATUS_REFUSED, "not-project", `Port ${where.port} is not open to the preview`)
      req.resume()
      return
    }
    if (!decision.allowed) {
      sendPage(res, 403, PREVIEW_STATUS_REFUSED, decision.reason, `Port ${where.port} is not open to the preview`)
      req.resume()
      return
    }
    const mode = modeOf(req)
    const mount = previewMountOf(req) ?? defaultMount(where.port)
    if (req.method === "OPTIONS" && mode === "prefix" && previewMountOf(req) !== null) {
      // CORS preflight of the sandboxed frame: answered here, the dev server never sees it.
      const requested = req.headers["access-control-request-headers"]
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, POST, PUT, PATCH, DELETE",
        "Access-Control-Allow-Headers": typeof requested === "string" && requested ? requested : "*",
        "Access-Control-Max-Age": "600",
        "Content-Length": "0",
        "Cache-Control": "no-store",
      })
      res.end()
      req.resume()
      return
    }
    const hosts = selfHosts()
    await new Promise<void>((resolve) => {
      const upstream = httpRequest({
        host: decision.host,
        port: where.port,
        method: req.method,
        path: where.path,
        headers: upstreamRequestHeaders(req.headers, where.port, mode, false, mount),
        agent,
      })
      let done = false
      const finish = () => {
        if (done) return
        done = true
        resolve()
      }
      res.on("close", () => {
        if (!res.writableFinished) upstream.destroy()
        finish()
      })
      upstream.on("error", (error: NodeJS.ErrnoException) => {
        if (!res.headersSent) {
          const refused = error.code === "ECONNREFUSED" || error.code === "EADDRNOTAVAIL" || error.code === "ECONNRESET"
          if (!refused) log(`[preview] :${where.port} ${req.method} -> ${error.code ?? error.message}`)
          sendPage(res, 502, PREVIEW_STATUS_UNAVAILABLE, "upstream_unavailable", `Nothing is listening on port ${where.port}`)
        } else res.destroy()
        finish()
      })
      upstream.on("response", (response) => {
        const headers = responseHeaders(response.headers, where.port, mode, hosts, mount)
        const type = String(response.headers["content-type"] ?? "")
        const encoding = String(response.headers["content-encoding"] ?? "identity").toLowerCase()
        const length = Number(response.headers["content-length"] ?? "0")
        const rewrite = mode === "prefix" && /text\/html/i.test(type) && encoding === "identity" && req.method !== "HEAD" && length <= maxRewrite
        const compress = shouldGzip({ method: req.method, acceptEncoding: req.headers["accept-encoding"], status: response.statusCode ?? 502, headers: response.headers })
        if (!rewrite) {
          if (compress) {
            res.writeHead(response.statusCode ?? 502, response.statusMessage, gzipHeaders(headers))
            const zip = createGzip({ level: GZIP_LEVEL })
            zip.on("error", () => res.destroy())
            response.on("error", () => res.destroy())
            response.pipe(zip).pipe(res)
            return
          }
          res.writeHead(response.statusCode ?? 502, response.statusMessage, headers)
          response.pipe(res)
          response.on("error", () => res.destroy())
          return
        }
        const chunks: Buffer[] = []
        let size = 0
        let passthrough = false
        response.on("data", (chunk: Buffer) => {
          if (passthrough) return
          size += chunk.length
          chunks.push(chunk)
          if (size > maxRewrite) {
            // Too big to rewrite: send what came so far and stream the rest unchanged.
            passthrough = true
            res.writeHead(response.statusCode ?? 502, response.statusMessage, headers)
            res.write(Buffer.concat(chunks))
            response.pipe(res)
          }
        })
        response.on("end", () => {
          if (passthrough) return
          const body = Buffer.from(rewriteHtml(Buffer.concat(chunks).toString("utf8"), where.port, mount), "utf8")
          if (compress && body.length >= MIN_COMPRESS_BYTES) {
            gzip(body, { level: GZIP_LEVEL }, (error, zipped) => {
              if (error) {
                res.destroy()
                return
              }
              const out = gzipHeaders(headers)
              out["content-length"] = String(zipped.length)
              res.writeHead(response.statusCode ?? 502, response.statusMessage, out)
              res.end(zipped)
            })
            return
          }
          delete headers["content-length"]
          headers["content-length"] = String(body.length)
          res.writeHead(response.statusCode ?? 502, response.statusMessage, headers)
          res.end(body)
        })
        response.on("error", () => res.destroy())
      })
      req.pipe(upstream)
    })
  }

  const upgrade: PreviewHandler["upgrade"] = async (req, socket, head, caller) => {
    let pathname: string
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname
    } catch {
      rejectSocket(socket, 400, "Bad Request", "bad_request")
      return
    }
    const where = target(req, pathname)
    if (!where || "redirect" in where) {
      rejectSocket(socket, 404, "Not Found", "not_found")
      return
    }
    const decision = await deps.decide(where.port)
    if (decision.allowed && !memberAllowed(decision, caller)) {
      rejectSocket(socket, 403, PREVIEW_STATUS_REFUSED, "not-project")
      return
    }
    if (!decision.allowed) {
      rejectSocket(socket, 403, PREVIEW_STATUS_REFUSED, decision.reason)
      return
    }
    const headers = upstreamRequestHeaders(req.headers, where.port, modeOf(req), true, previewMountOf(req) ?? defaultMount(where.port))
    await new Promise<void>((resolve) => {
      const upstream = connect({ host: decision.host, port: where.port })
      let connected = false
      upstream.once("connect", () => {
        connected = true
        const lines = [`${req.method ?? "GET"} ${where.path} HTTP/1.1`]
        for (const [name, value] of Object.entries(headers)) {
          for (const item of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${item.replace(/[\r\n]/g, "")}`)
        }
        upstream.write(`${lines.join("\r\n")}\r\n\r\n`)
        if (head.length) upstream.write(head)
        upstream.setNoDelay(true)
        socket.pipe(upstream)
        upstream.pipe(socket)
        resolve()
      })
      upstream.on("error", () => {
        if (!connected) {
          rejectSocket(socket, 502, PREVIEW_STATUS_UNAVAILABLE, "upstream_unavailable")
          resolve()
        } else socket.destroy()
      })
      upstream.on("close", () => socket.destroy())
      socket.on("error", () => upstream.destroy())
      socket.on("close", () => upstream.destroy())
    })
  }

  return { http, upgrade, close: () => agent.destroy() }
}
