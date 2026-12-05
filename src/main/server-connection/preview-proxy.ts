/**
 * The desktop half of the server-routed preview (src/shared/preview-proxy.ts).
 *
 * Why a local HTTP proxy and not a custom protocol: a dev server's page must
 * live at the root of an ordinary http origin. Next and Vite open their HMR
 * WebSocket to `ws://<location.host>/...`, and Electron's protocol handlers
 * (`protocol.handle`) serve requests only, never WebSocket upgrades, so a
 * `gora-preview://` page would load but HMR (and every app WebSocket) would
 * fail. A loopback HTTP server takes the upgrade like any dev server does.
 *
 * One listener per server port, on 127.0.0.1, started on demand: every request
 * and upgrade is forwarded to `<server>/preview/<port>/<path>` over the
 * existing server connection (the SSH tunnel), with the device token added
 * here in the main process; the webview only ever sees
 * `http://127.0.0.1:<local>/`. The listener refuses other `Host` names (DNS
 * rebinding) and never forwards outside `/preview/<port>/`.
 *
 * Lifecycle: the renderer holds a lease per mounted preview and renews it
 * while mounted (`open` again); `release` when the tab goes. A listener stops
 * once no lease is held and no socket is open (after a short grace), or when
 * nothing has used it for `idleMs`, and restarts on the same local port on the
 * next `open`, so the page keeps its origin (cookies, storage) within a launch.
 */
import { Agent as HttpAgent, createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { Agent as HttpsAgent, request as httpsRequest } from "node:https"
import type { AddressInfo, Socket } from "node:net"
import type { Duplex } from "node:stream"
import { PREVIEW_MODE_HEADER, PREVIEW_MODE_ROOT, PREVIEW_MAX_PORT, PREVIEW_SITE_AUTHORIZATION_HEADER } from "../../shared/preview-proxy"

export interface PreviewUpstream {
  /** `http://127.0.0.1:<tunnel>` (or the server's https base URL). */
  baseUrl: string
  /** Authorization and protocol headers; added to every forwarded request. */
  headers: Record<string, string>
}

export interface PreviewProxyOptions {
  upstream: () => PreviewUpstream | null
  /** Stop a listener nobody used for this long (default 10 min). */
  idleMs?: number
  /** A lease not renewed for this long is dropped (default 2 min; the renderer renews every 45 s). */
  leaseTtlMs?: number
  /** Wait this long after the last lease goes before stopping (default 5 s, survives a remount). */
  releaseGraceMs?: number
  /** How often leases and idleness are checked (default 15 s). */
  sweepMs?: number
  /** Preferred local port for a server port; 0 = any. Default: 41000 + port % 8000, outside the ephemeral range. */
  preferredLocalPort?: (serverPort: number) => number
  now?: () => number
  log?: (message: string) => void
}

export interface PreviewProxyHandle {
  port: number
  localPort: number
  url: string
}

const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"])

/**
 * The server path for a request the local proxy received: always under
 * `/preview/<port>/`, whatever `..`, encoded dots or absolute-form targets the
 * request holds; null for a request that tries to leave it.
 */
export function previewUpstreamPath(port: number, rawUrl: string | undefined): string | null {
  let url: URL
  try {
    url = new URL(rawUrl ?? "/", "http://preview.invalid")
  } catch {
    return null
  }
  if (url.host !== "preview.invalid") return null
  const path = `/preview/${port}${url.pathname}${url.search}`
  try {
    if (!new URL(path, "http://check.invalid").pathname.startsWith(`/preview/${port}/`)) return null
  } catch {
    return null
  }
  return path
}

function forwardedHeaders(headers: IncomingHttpHeaders, upstream: PreviewUpstream, upgrade: boolean): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || name === "host" || name === "authorization" || name.startsWith("x-gora-")) continue
    if (HOP_BY_HOP.has(name) && !(upgrade && (name === "upgrade" || name === "connection"))) continue
    out[name] = value
  }
  if (upgrade) {
    out.connection = "Upgrade"
    out.upgrade = typeof headers.upgrade === "string" ? headers.upgrade : "websocket"
  }
  out[PREVIEW_MODE_HEADER] = PREVIEW_MODE_ROOT
  // The device token takes Authorization on the hop to the server; the page's own value rides along and is restored there.
  if (typeof headers.authorization === "string" && headers.authorization) out[PREVIEW_SITE_AUTHORIZATION_HEADER] = headers.authorization
  return { ...out, ...upstream.headers }
}

function plainPage(res: ServerResponse, status: number, message: string): void {
  const body = `<!doctype html><meta charset="utf-8"><body style="font:14px system-ui;padding:24px;color:#555"><p>${message}</p></body>`
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Content-Length": String(Buffer.byteLength(body)), "Cache-Control": "no-store" })
  res.end(body)
}

interface Listener {
  port: number
  server: Server
  localPort: number
  leases: Map<string, number>
  sockets: Set<Duplex>
  lastActivity: number
  emptySince: number | null
}

export class PreviewProxyManager {
  private readonly options: PreviewProxyOptions
  private readonly listeners = new Map<number, Listener>()
  private readonly starting = new Map<number, Promise<Listener>>()
  /** Local port each server port had, reused when it restarts. */
  private readonly lastLocalPort = new Map<number, number>()
  private sweepTimer: ReturnType<typeof setInterval> | null = null
  private readonly httpAgent = new HttpAgent({ keepAlive: true, maxSockets: 16 })
  private readonly httpsAgent = new HttpsAgent({ keepAlive: true, maxSockets: 16 })

  constructor(options: PreviewProxyOptions) {
    this.options = options
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  private log(message: string): void {
    ;(this.options.log ?? ((line: string) => console.warn(line)))(message)
  }

  /** Start (or reuse) the listener for `port` and hold `leaseId` on it. */
  async open(port: number, leaseId: string): Promise<PreviewProxyHandle> {
    if (!Number.isInteger(port) || port < 1 || port > PREVIEW_MAX_PORT) throw new Error(`invalid port ${port}`)
    const listener = this.listeners.get(port) ?? (await this.start(port))
    listener.leases.set(leaseId, this.now())
    listener.lastActivity = this.now()
    listener.emptySince = null
    this.ensureSweep()
    return { port, localPort: listener.localPort, url: `http://127.0.0.1:${listener.localPort}/` }
  }

  /** The preview that held `leaseId` went away. */
  release(port: number, leaseId: string): void {
    const listener = this.listeners.get(port)
    if (!listener) return
    listener.leases.delete(leaseId)
    if (listener.leases.size === 0 && listener.emptySince === null) listener.emptySince = this.now()
    const grace = this.options.releaseGraceMs ?? 5_000
    if (grace === 0) this.sweep()
    else setTimeout(() => this.sweep(), grace + 50).unref?.()
  }

  /** Server ports with a running listener (tests, diagnostics). */
  active(): number[] {
    return [...this.listeners.keys()].sort((a, b) => a - b)
  }

  /** Check leases and idleness now (the timer calls this). */
  sweep(): void {
    const now = this.now()
    const ttl = this.options.leaseTtlMs ?? 120_000
    const idle = this.options.idleMs ?? 600_000
    const grace = this.options.releaseGraceMs ?? 5_000
    for (const listener of [...this.listeners.values()]) {
      for (const [id, renewed] of listener.leases) if (now - renewed > ttl) listener.leases.delete(id)
      if (listener.leases.size === 0 && listener.emptySince === null) listener.emptySince = now
      const unused = listener.sockets.size === 0 && now - listener.lastActivity >= idle
      const released = listener.leases.size === 0 && listener.sockets.size === 0 && listener.emptySince !== null && now - listener.emptySince >= grace
      if (unused || released) void this.stop(listener.port)
    }
    if (this.listeners.size === 0 && this.sweepTimer) {
      clearInterval(this.sweepTimer)
      this.sweepTimer = null
    }
  }

  async stop(port: number): Promise<void> {
    const listener = this.listeners.get(port)
    if (!listener) return
    this.listeners.delete(port)
    for (const socket of listener.sockets) socket.destroy()
    await new Promise<void>((resolve) => {
      listener.server.close(() => resolve())
      listener.server.closeAllConnections()
    })
  }

  /** Stop everything (app shutdown, the server target went away). */
  async closeAll(): Promise<void> {
    await Promise.all([...this.listeners.keys()].map((port) => this.stop(port)))
    if (this.sweepTimer) clearInterval(this.sweepTimer)
    this.sweepTimer = null
    this.httpAgent.destroy()
    this.httpsAgent.destroy()
  }

  private ensureSweep(): void {
    if (this.sweepTimer) return
    this.sweepTimer = setInterval(() => this.sweep(), this.options.sweepMs ?? 15_000)
    this.sweepTimer.unref?.()
  }

  private start(port: number): Promise<Listener> {
    const pending = this.starting.get(port)
    if (pending) return pending
    const promise = this.listen(port).finally(() => this.starting.delete(port))
    this.starting.set(port, promise)
    return promise
  }

  private async listen(port: number): Promise<Listener> {
    const listener: Listener = {
      port,
      server: createServer(),
      localPort: 0,
      leases: new Map(),
      sockets: new Set(),
      lastActivity: this.now(),
      emptySince: null,
    }
    const { server } = listener
    server.on("request", (req, res) => this.forward(listener, req, res))
    server.on("upgrade", (req, socket, head) => this.forwardUpgrade(listener, req, socket, head))
    server.on("connection", (socket: Socket) => socket.setNoDelay(true))
    const preferred = this.lastLocalPort.get(port) ?? (this.options.preferredLocalPort ?? ((p) => 41_000 + (p % 8_000)))(port)
    const bind = (localPort: number) =>
      new Promise<number>((resolve, reject) => {
        const onError = (error: Error) => {
          server.off("listening", onListening)
          reject(error)
        }
        const onListening = () => {
          server.off("error", onError)
          resolve((server.address() as AddressInfo).port)
        }
        server.once("error", onError)
        server.once("listening", onListening)
        server.listen(localPort, "127.0.0.1")
      })
    try {
      listener.localPort = await bind(preferred)
    } catch {
      listener.localPort = await bind(0)
    }
    server.unref()
    this.lastLocalPort.set(port, listener.localPort)
    this.listeners.set(port, listener)
    return listener
  }

  /** DNS rebinding guard: only this listener's own loopback names. */
  private hostAllowed(listener: Listener, host: string | undefined): boolean {
    if (!host) return false
    const value = host.toLowerCase()
    return value === `127.0.0.1:${listener.localPort}` || value === `localhost:${listener.localPort}`
  }

  private request(upstream: PreviewUpstream, path: string, method: string | undefined, headers: Record<string, string | string[]>) {
    const base = new URL(upstream.baseUrl)
    const https = base.protocol === "https:"
    const basePath = base.pathname.replace(/\/+$/, "")
    return (https ? httpsRequest : httpRequest)({
      protocol: base.protocol,
      hostname: base.hostname.replace(/^\[|\]$/g, ""),
      port: base.port || (https ? 443 : 80),
      method,
      path: `${basePath}${path}`,
      headers,
      agent: https ? this.httpsAgent : this.httpAgent,
    })
  }

  private forward(listener: Listener, req: IncomingMessage, res: ServerResponse): void {
    listener.lastActivity = this.now()
    if (!this.hostAllowed(listener, req.headers.host)) {
      plainPage(res, 421, "Misdirected request")
      req.resume()
      return
    }
    const path = previewUpstreamPath(listener.port, req.url)
    const upstream = this.options.upstream()
    if (!path || !upstream) {
      plainPage(res, path ? 503 : 400, path ? "Gora is not connected to its server." : "Bad request")
      req.resume()
      return
    }
    const outgoing = this.request(upstream, path, req.method, forwardedHeaders(req.headers, upstream, false))
    outgoing.on("response", (response) => {
      const headers: Record<string, string | string[]> = {}
      for (const [name, value] of Object.entries(response.headers)) if (value !== undefined && !HOP_BY_HOP.has(name)) headers[name] = value
      res.writeHead(response.statusCode ?? 502, response.statusMessage, headers)
      response.pipe(res)
      response.on("error", () => res.destroy())
    })
    outgoing.on("error", (error) => {
      if (res.headersSent) {
        res.destroy()
        return
      }
      this.log(`[preview-proxy] :${listener.port} ${req.method} -> ${error.message}`)
      plainPage(res, 502, "The Gora server did not answer.")
    })
    res.on("close", () => {
      listener.lastActivity = this.now()
      if (!res.writableFinished) outgoing.destroy()
    })
    req.pipe(outgoing)
  }

  private forwardUpgrade(listener: Listener, req: IncomingMessage, socket: Duplex, head: Buffer): void {
    listener.lastActivity = this.now()
    const refuse = (status: number, text: string) => {
      try {
        socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
      } catch {
        /* gone */
      }
      socket.destroy()
    }
    if (!this.hostAllowed(listener, req.headers.host)) return refuse(421, "Misdirected Request")
    const path = previewUpstreamPath(listener.port, req.url)
    const upstream = this.options.upstream()
    if (!path) return refuse(400, "Bad Request")
    if (!upstream) return refuse(503, "Service Unavailable")
    listener.sockets.add(socket)
    socket.once("close", () => {
      listener.sockets.delete(socket)
      listener.lastActivity = this.now()
    })
    socket.on("error", () => socket.destroy())
    const outgoing = this.request(upstream, path, req.method ?? "GET", forwardedHeaders(req.headers, upstream, true))
    outgoing.on("upgrade", (response, upstreamSocket, upstreamHead) => {
      const lines = [`HTTP/1.1 ${response.statusCode ?? 101} ${response.statusMessage ?? "Switching Protocols"}`]
      for (let index = 0; index < response.rawHeaders.length; index += 2) lines.push(`${response.rawHeaders[index]}: ${response.rawHeaders[index + 1]}`)
      socket.write(`${lines.join("\r\n")}\r\n\r\n`)
      if (upstreamHead.length) socket.write(upstreamHead)
      if (head.length) upstreamSocket.write(head)
      upstreamSocket.on("error", () => socket.destroy())
      upstreamSocket.on("close", () => socket.destroy())
      socket.on("close", () => upstreamSocket.destroy())
      upstreamSocket.pipe(socket)
      socket.pipe(upstreamSocket)
    })
    outgoing.on("response", (response) => {
      // Refused (403 not a project port, 502 nothing listening, 401...): pass the status on and close.
      const lines = [`HTTP/1.1 ${response.statusCode ?? 502} ${response.statusMessage ?? ""}`, "Connection: close"]
      for (let index = 0; index < response.rawHeaders.length; index += 2) {
        const name = response.rawHeaders[index]!.toLowerCase()
        if (!HOP_BY_HOP.has(name)) lines.push(`${response.rawHeaders[index]}: ${response.rawHeaders[index + 1]}`)
      }
      socket.write(`${lines.join("\r\n")}\r\n\r\n`)
      response.pipe(socket)
    })
    outgoing.on("error", () => refuse(502, "Bad Gateway"))
    outgoing.end()
  }
}
