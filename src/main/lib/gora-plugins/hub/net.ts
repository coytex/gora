/**
 * The only network door of plugin code paths: HTTPS to public addresses. Each connection resolves the name itself, refuses
 * every address that is not public (loopback, private, link-local, CGNAT, reserved) and connects to the address it checked,
 * so a name that changes its answer between the check and the connection (DNS rebinding) reaches nothing. Redirects are never
 * followed by `pinnedFetch` (the caller sees the 3xx); `fetchBytes` follows a few and checks every hop again.
 *
 * `allowPrivate` exists for tests against a server on this machine; nothing in production sets it.
 */
import { request as httpRequest, type IncomingMessage } from "node:http"
import { request as httpsRequest } from "node:https"
import { lookup as dnsLookup } from "node:dns/promises"
import { isIP } from "node:net"
import { Readable } from "node:stream"
import { isPublicAddress } from "../../chat-files/screenshot-tool"

export class NetError extends Error {
  constructor(readonly reason: "private_host" | "network" | "too_large" | "bad_scheme" | "timeout", detail = "") {
    super(detail ? `${reason}: ${detail}` : reason)
    this.name = "NetError"
  }
}

export interface NetOptions {
  /** Tests only: `true` lets every host be private and plain http; a list names the exact hosts that may. */
  allowPrivate?: boolean | readonly string[]
  resolver?: (hostname: string) => Promise<string[]>
}

const defaultResolver = async (hostname: string) => (await dnsLookup(hostname, { all: true })).map((entry) => entry.address)

const mayBePrivate = (options: NetOptions, hostname: string): boolean =>
  options.allowPrivate === true || (Array.isArray(options.allowPrivate) && options.allowPrivate.includes(hostname.replace(/^\[|\]$/g, "")))

async function resolvePublic(hostname: string, options: NetOptions): Promise<string[]> {
  const host = hostname.replace(/^\[|\]$/g, "")
  const addresses = isIP(host) ? [host] : await (options.resolver ?? defaultResolver)(host)
  if (!addresses.length) throw new NetError("network", "no address")
  if (!mayBePrivate(options, host) && addresses.some((address) => !isPublicAddress(address))) throw new NetError("private_host", host)
  return addresses
}

export function lookupFor(options: NetOptions) {
  return (hostname: string, lookupOptions: unknown, callback: (error: Error | null, address?: unknown, family?: number) => void): void => {
    void resolvePublic(hostname, options).then((addresses) => {
      const wantAll = typeof lookupOptions === "object" && lookupOptions !== null && (lookupOptions as { all?: boolean }).all
      if (wantAll) callback(null, addresses.map((address) => ({ address, family: isIP(address) })))
      else callback(null, addresses[0], isIP(addresses[0]!))
    }, (error) => callback(error as Error))
  }
}

function schemeOk(url: URL, options: NetOptions): void {
  if (url.protocol === "https:") return
  if (url.protocol === "http:" && mayBePrivate(options, url.hostname)) return
  throw new NetError("bad_scheme", url.protocol)
}

/** One request, returned as a web Response whose body streams. The headers arrive within `headerTimeoutMs`. */
export function pinnedFetch(options: NetOptions = {}, headerTimeoutMs = 30_000): typeof fetch {
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url)
    schemeOk(url, options)
    const headers = new Headers(input instanceof Request ? input.headers : undefined)
    new Headers(init.headers).forEach((value, key) => headers.set(key, value))
    const method = (init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
    let body: Buffer | undefined
    const rawBody = init.body ?? undefined
    if (typeof rawBody === "string") body = Buffer.from(rawBody)
    else if (rawBody instanceof URLSearchParams) { body = Buffer.from(rawBody.toString()); if (!headers.has("content-type")) headers.set("content-type", "application/x-www-form-urlencoded;charset=UTF-8") }
    else if (rawBody instanceof ArrayBuffer) body = Buffer.from(rawBody)
    else if (ArrayBuffer.isView(rawBody)) body = Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength)
    if (body && !headers.has("content-length")) headers.set("content-length", String(body.length))
    const signal = init.signal ?? undefined
    // A literal address never reaches the lookup below (node connects to it directly), so it is judged here; a name is judged at connect time.
    const literal = url.hostname.replace(/^\[|\]$/g, "")
    if (isIP(literal) && !mayBePrivate(options, literal) && !isPublicAddress(literal)) throw new NetError("private_host", literal)
    return await new Promise<Response>((resolve, reject) => {
      if (signal?.aborted) { reject(new DOMException("aborted", "AbortError")); return }
      const send = url.protocol === "https:" ? httpsRequest : httpRequest
      const sent: Record<string, string> = {}
      headers.forEach((value, key) => { sent[key] = value })
      const req = send(url, { method, headers: sent, lookup: lookupFor(options) as never }, (res: IncomingMessage) => {
        clearTimeout(timer)
        const out = new Headers()
        for (const [key, value] of Object.entries(res.headers)) for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) out.append(key, item)
        const status = res.statusCode ?? 502
        const empty = status === 204 || status === 205 || status === 304
        if (empty) res.resume()
        resolve(new Response(empty ? null : (Readable.toWeb(res) as unknown as ReadableStream), { status, statusText: res.statusMessage ?? "", headers: out }))
      })
      const timer = setTimeout(() => req.destroy(new NetError("timeout", "no response")), headerTimeoutMs)
      const onAbort = () => req.destroy(new DOMException("aborted", "AbortError"))
      signal?.addEventListener("abort", onAbort, { once: true })
      req.on("error", (error) => { clearTimeout(timer); reject(error instanceof NetError || (error as Error).name === "AbortError" ? error : error instanceof Error && error.message.startsWith("private_host") ? new NetError("private_host") : new NetError("network", (error as Error).message)) })
      req.on("close", () => signal?.removeEventListener("abort", onAbort))
      if (body) req.write(body)
      req.end()
    })
  }) as typeof fetch
}

/** GET with a byte cap and a total deadline; up to `maxRedirects` redirects, each one checked as a new address. */
export async function fetchBytes(rawUrl: string, config: { maxBytes: number; timeoutMs?: number; maxRedirects?: number; net?: NetOptions; headers?: Record<string, string> }): Promise<{ bytes: Buffer; url: string; contentType: string | null }> {
  const options = config.net ?? {}
  const deadline = AbortSignal.timeout(config.timeoutMs ?? 30_000)
  const fetcher = pinnedFetch(options)
  let url = rawUrl
  for (let hop = 0; hop <= (config.maxRedirects ?? 3); hop++) {
    const response = await fetcher(url, { signal: deadline, headers: config.headers }).catch((error) => { throw deadline.aborted ? new NetError("timeout") : error })
    if (response.status >= 300 && response.status < 400 && response.headers.get("location")) {
      await response.body?.cancel().catch(() => undefined)
      url = new URL(response.headers.get("location")!, url).toString()
      continue
    }
    if (response.status !== 200) { await response.body?.cancel().catch(() => undefined); throw new NetError("network", `HTTP ${response.status}`) }
    const declared = Number(response.headers.get("content-length") ?? "0")
    if (declared > config.maxBytes) { await response.body?.cancel().catch(() => undefined); throw new NetError("too_large") }
    const chunks: Buffer[] = []
    let total = 0
    const reader = response.body?.getReader()
    if (reader) for (;;) {
      const { done, value } = await reader.read().catch((error) => { throw deadline.aborted ? new NetError("timeout") : error })
      if (done) break
      total += value.length
      if (total > config.maxBytes) { await reader.cancel().catch(() => undefined); throw new NetError("too_large") }
      chunks.push(Buffer.from(value))
    }
    return { bytes: Buffer.concat(chunks), url, contentType: response.headers.get("content-type") }
  }
  throw new NetError("network", "too many redirects")
}
