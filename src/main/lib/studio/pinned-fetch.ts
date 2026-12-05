/**
 * Студия: a fetch for provider calls whose connection is pinned to a validated address (see `pinnedFetch`). Shared by the
 * custom adapters and the output downloader.
 */
import { lookup as dnsLookup } from "node:dns"
import https from "node:https"
import { isIP } from "node:net"
import { Readable } from "node:stream"
import { blockedAddress } from "./download"
import { StudioFailure } from "./errors"

/**
 * A fetch whose connection is pinned to a validated address: the name is resolved once, by the socket's own lookup, and an
 * answer with any blocked address is refused right there. The address that is checked is the address that is used, so a host
 * that answers differently the second time (DNS rebinding) cannot reach a private network. It never follows a redirect:
 * `redirect: "error"` throws on one, anything else hands the 3xx answer to the caller.
 */
export function pinnedFetch(resolve?: (host: string) => Promise<string[]>): typeof fetch {
  const lookup = (hostname: string, opts: { all?: boolean; family?: number }, callback: (error: Error | null, address: unknown, family?: number) => void) => {
    const finish = (addresses: { address: string; family: number }[]) => {
      if (addresses.length === 0 || addresses.some((entry) => blockedAddress(entry.address))) {
        callback(new StudioFailure("bad-request", "The provider's address is not a public https address"), opts.all ? [] : "", 0)
        return
      }
      if (opts.all) callback(null, addresses)
      else callback(null, addresses[0]!.address, addresses[0]!.family)
    }
    if (resolve) {
      resolve(hostname).then((list) => finish(list.map((address) => ({ address, family: isIP(address) === 6 ? 6 : 4 }))), (error: unknown) => callback(error instanceof Error ? error : new Error(String(error)), opts.all ? [] : "", 0))
      return
    }
    dnsLookup(hostname, { all: true, ...(opts.family ? { family: opts.family } : {}) }, (error, addresses) => {
      if (error) callback(error, opts.all ? [] : "", 0)
      else finish(addresses)
    })
  }
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const request = new Request(input instanceof URL ? input.href : input, init)
    const url = new URL(request.url)
    if (url.protocol !== "https:") throw new StudioFailure("bad-request", "The provider's address is not a public https address")
    const body = request.body ? Buffer.from(await request.arrayBuffer()) : null
    const headers: Record<string, string> = {}
    request.headers.forEach((value, name) => { headers[name] = value })
    if (body) headers["content-length"] = String(body.length)
    return new Promise<Response>((resolveResponse, reject) => {
      const req = https.request({
        protocol: "https:", hostname: url.hostname.replace(/^\[|\]$/g, ""), port: url.port || 443, path: url.pathname + url.search, method: request.method, headers, agent: false,
        lookup: lookup as never,
      }, (res) => {
        const status = res.statusCode ?? 0
        if (status >= 300 && status < 400 && request.redirect === "error") {
          res.resume()
          reject(new TypeError("The provider answered with a redirect"))
          return
        }
        const responseHeaders = new Headers()
        for (const [name, value] of Object.entries(res.headers)) {
          if (Array.isArray(value)) for (const item of value) responseHeaders.append(name, item)
          else if (value !== undefined) responseHeaders.set(name, value)
        }
        const empty = status === 204 || status === 205 || status === 304 || (status >= 100 && status < 200)
        if (empty) res.resume()
        resolveResponse(new Response(empty ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), { status, headers: responseHeaders }))
      })
      const abort = () => req.destroy(request.signal.reason instanceof Error ? request.signal.reason : new Error("aborted"))
      if (request.signal.aborted) { abort(); reject(request.signal.reason instanceof Error ? request.signal.reason : new Error("aborted")); return }
      request.signal.addEventListener("abort", abort, { once: true })
      req.on("error", (error) => { request.signal.removeEventListener("abort", abort); reject(error) })
      req.end(body ?? undefined)
    })
  }) as typeof fetch
}
