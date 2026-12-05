/**
 * The HTTP face of the web module, mounted by `createServerHttp` (src/server/http.ts) when GORA_WEB_ENABLED=1:
 *
 *   GET  /app/*, /web-assets/*   the built web app (./web-static.ts)
 *   GET  /                       redirect to /app/
 *   GET  /web/session            the page asks who it is: the cookie's session, with its csrf value, or 401
 *   POST /web/login/start        {invite?} a pairing request: id, poll secret, the short code the owner compares
 *   POST /web/login/poll         {id, secret} pending | approved (sets the cookie) | denied | expired
 *   POST /web/login/code         {code} a one-time code the owner minted (sets the cookie)
 *   POST /web/logout             ends this browser's session (revokes its device)
 *
 * And the checks the transport applies to a request that carries the cookie instead of a Bearer token:
 * `guardCookieRequest` (Origin allowlist, `x-gora-csrf` on mutations) and `hardenResponse` (nosniff, sandboxed HTML).
 * Nothing here ever prints a token, a cookie or a code.
 */
import type { IncomingMessage, ServerResponse } from "node:http"
import { WEB_CSRF_HEADER, WebAuthError, type WebAuthService } from "./web-auth"
import { createStaticServer, WEB_APP_PREFIX, WEB_BUNDLE_PREFIX } from "./web-static"

export const WEB_API_PREFIX = "/web/"
const MAX_BODY_BYTES = 4 * 1024

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(payload)),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  })
  res.end(payload)
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    const type = String(req.headers["content-type"] ?? "")
    if (!/^application\/json\b/i.test(type)) return resolve(null)
    const chunks: Buffer[] = []
    let size = 0
    req.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        resolve(null)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => {
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")
        resolve(parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null)
      } catch {
        resolve(null)
      }
    })
    req.on("error", () => resolve(null))
  })
}

const header = (req: IncomingMessage, name: string): string | undefined => {
  const value = req.headers[name]
  return Array.isArray(value) ? value[0] : value
}

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"])
/** Responses a browser would run as a document: they get a sandbox without allow-same-origin, so they can never use the cookie. */
const ACTIVE_CONTENT = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml)\b/i
const SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads"

export interface WebGuardFailure {
  status: number
  error: "origin_not_allowed" | "csrf"
}

export interface WebTransport {
  /** Paths this module answers (`/web/*`, `/app/*`, `/web-assets/*`, `/`). */
  owns(pathname: string): boolean
  handle(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void>
  /** The cookie session's token (no Bearer header present), or null. Origin and csrf are `guardCookieRequest`'s job. */
  cookieToken(req: IncomingMessage): string | null
  /** Null when a cookie-carrying request may go on; otherwise why not. Requests with a Bearer header are not judged. */
  guardCookieRequest(req: IncomingMessage): WebGuardFailure | null
  /** A WebSocket upgrade: a browser origin must be on the allowlist (cookie or not); a cookie also needs the Origin to be present. */
  guardUpgrade(req: IncomingMessage): WebGuardFailure | null
  /** Security headers for an answer to an authenticated request (applied before the handler writes). */
  hardenResponse(req: IncomingMessage, res: ServerResponse, pathname: string, byCookie: boolean): void
  /** Resolve the device a cookie token stands for (expiry applies), or null. */
  authenticateCookie(token: string): { id: string } | null
  csrfValid(token: string, presented: string | undefined): boolean
  service: WebAuthService
}

export function createWebTransport(service: WebAuthService): WebTransport {
  const config = service.config
  const serveStatic = createStaticServer({
    root: config.root,
    connectSources: (req) => {
      const host = header(req, "host")
      return host && /^[A-Za-z0-9.:\-\[\]]+$/.test(host) ? [`ws://${host}`, `wss://${host}`] : []
    },
    extraHeaders: (req): Record<string, string> => (service.secureTransport(req) ? { "Strict-Transport-Security": "max-age=31536000" } : {}),
  })

  const originOk = (req: IncomingMessage): boolean => service.originAllowed(header(req, "origin"), header(req, "host"))

  async function login(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    const ip = service.clientIp(req)
    const userAgent = header(req, "user-agent") ?? null
    const body = await readJson(req)
    if (!body) return sendJson(res, 400, { error: "invalid_body" })
    try {
      if (pathname === "/web/login/start") {
        const invite = typeof body.invite === "string" && body.invite.trim() ? body.invite.trim() : undefined
        if (body.invite !== undefined && invite === undefined) return sendJson(res, 400, { error: "invalid_body" })
        const started = service.startRequest({ ip, userAgent, ...(invite ? { invite } : {}) })
        return sendJson(res, 201, started)
      }
      if (pathname === "/web/login/poll") {
        if (typeof body.id !== "string" || typeof body.secret !== "string" || body.id.length > 64 || body.secret.length > 128) return sendJson(res, 400, { error: "invalid_body" })
        const result = service.poll(body.id, body.secret, ip)
        if (result.status === "approved" && result.token) return sendJson(res, 200, { status: "approved" }, { "Set-Cookie": service.sessionCookie(result.token) })
        return sendJson(res, 200, { status: result.status })
      }
      if (pathname === "/web/login/code") {
        if (typeof body.code !== "string" || body.code.length > 64) return sendJson(res, 400, { error: "invalid_body" })
        const admitted = service.redeemCode(body.code, { ip, userAgent })
        return sendJson(res, 200, { status: "approved" }, { "Set-Cookie": service.sessionCookie(admitted.token) })
      }
    } catch (error) {
      if (error instanceof WebAuthError) {
        const retry = error.retryAfterSeconds
        if (error.code === "limit" || error.code === "locked") return sendJson(res, 429, { error: "too_many_attempts", retryAfterSeconds: retry }, { "Retry-After": String(Math.max(1, retry)) })
        if (error.code === "invalid-code") return sendJson(res, 401, { error: "invalid_code" })
        if (error.code === "invalid-invite") return sendJson(res, 401, { error: "invalid_invite" })
        if (error.code === "device-limit") return sendJson(res, 409, { error: "device_limit" })
        return sendJson(res, 503, { error: "unavailable" })
      }
      throw error
    }
    sendJson(res, 404, { error: "not_found" })
  }

  return {
    service,
    owns: (pathname) =>
      pathname === "/" || pathname === WEB_APP_PREFIX || pathname.startsWith(`${WEB_APP_PREFIX}/`) || pathname.startsWith(`${WEB_BUNDLE_PREFIX}/`) || pathname.startsWith(WEB_API_PREFIX),
    async handle(req, res, pathname) {
      if (pathname === "/") {
        res.writeHead(302, { Location: `${WEB_APP_PREFIX}/`, "Cache-Control": "no-store" }).end()
        return
      }
      if (pathname.startsWith(WEB_API_PREFIX)) {
        if (pathname === "/web/session") {
          if (req.method !== "GET") return sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET" })
          const token = service.cookieToken(req)
          const info = token ? service.sessionInfo(token) : null
          if (!info) return sendJson(res, 401, { authenticated: false }, token ? { "Set-Cookie": service.clearCookie() } : {})
          return sendJson(res, 200, { authenticated: true, ...info })
        }
        const known = pathname === "/web/login/start" || pathname === "/web/login/poll" || pathname === "/web/login/code" || pathname === "/web/logout"
        if (!known) return sendJson(res, 404, { error: "not_found" })
        if (req.method !== "POST") return sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST" })
        // A browser always sends Origin on a POST: a foreign one is refused; a missing one is a non-browser client.
        if (header(req, "origin") !== undefined && !originOk(req)) return sendJson(res, 403, { error: "origin_not_allowed" })
        if (pathname === "/web/logout") {
          const token = service.cookieToken(req)
          if (!token) return sendJson(res, 401, { error: "unauthorized" })
          if (!originOk(req) || !service.csrfValid(token, header(req, WEB_CSRF_HEADER))) return sendJson(res, 403, { error: "csrf" })
          service.logout(token)
          return sendJson(res, 200, { ok: true }, { "Set-Cookie": service.clearCookie() })
        }
        return login(req, res, pathname)
      }
      if (!serveStatic(req, res, pathname)) sendJson(res, 404, { error: "not_found" })
    },
    cookieToken: (req) => service.cookieToken(req),
    authenticateCookie: (token) => service.authenticateCookie(token),
    csrfValid: (token, presented) => service.csrfValid(token, presented),
    guardCookieRequest(req) {
      const origin = header(req, "origin")
      if (origin !== undefined && !originOk(req)) return { status: 403, error: "origin_not_allowed" }
      if (!UNSAFE_METHODS.has((req.method ?? "GET").toUpperCase())) return null
      const token = service.cookieToken(req)
      if (!token) return null
      if (origin === undefined) return { status: 403, error: "origin_not_allowed" }
      if (!service.csrfValid(token, header(req, WEB_CSRF_HEADER))) return { status: 403, error: "csrf" }
      return null
    },
    guardUpgrade(req) {
      const origin = header(req, "origin")
      if (origin !== undefined && !originOk(req)) return { status: 403, error: "origin_not_allowed" }
      if (origin === undefined && service.cookieToken(req)) return { status: 403, error: "origin_not_allowed" }
      return null
    },
    hardenResponse(req, res, pathname, byCookie) {
      res.setHeader("X-Content-Type-Options", "nosniff")
      res.setHeader("Referrer-Policy", "no-referrer")
      if (service.secureTransport(req)) res.setHeader("Strict-Transport-Security", "max-age=31536000")
      if (!byCookie) return
      res.setHeader("Cross-Origin-Resource-Policy", "same-origin")
      // Anything a browser could run as a page (an agent's HTML, an SVG, a dev server's page) gets an opaque origin.
      const writeHead = res.writeHead.bind(res) as (...args: unknown[]) => ServerResponse
      ;(res as { writeHead: unknown }).writeHead = (status: number, ...rest: unknown[]) => {
        const headers = (typeof rest[0] === "object" && rest[0] !== null && !Array.isArray(rest[0]) ? rest[0] : typeof rest[1] === "object" ? rest[1] : null) as Record<string, unknown> | null
        const type = String(headers?.["Content-Type"] ?? headers?.["content-type"] ?? res.getHeader("content-type") ?? "")
        if (ACTIVE_CONTENT.test(type) && !pathname.startsWith("/files")) {
          if (headers) {
            for (const key of Object.keys(headers)) if (key.toLowerCase() === "content-security-policy") delete headers[key]
          }
          res.setHeader("Content-Security-Policy", SANDBOX)
        }
        return writeHead(status, ...rest)
      }
    },
  }
}
