/**
 * Addresses of the server-routed preview (src/shared/preview-proxy.ts), without the tRPC client so the dock can use
 * them anywhere. The chat remembers a preview as the dev server sees itself (`http://localhost:3000/path`, the
 * "logical" address); on a server target that is the server's localhost. The webview loads the same path from this
 * Mac's local proxy for that port (`http://127.0.0.1:<local>/path`).
 */
import { logicalPreviewUrl } from "../../../../shared/preview-proxy"

/**
 * Proxy base (origin plus path without a trailing slash) → server port, for turning webview addresses back into logical
 * ones. On the Mac the base is an origin of its own per port; in the web build it is a path of Gora's own origin
 * (`/preview-t/<ticket>/<port>`).
 */
const proxyBases = new Map<string, number>()

const baseOf = (url: URL): string => `${url.origin}${url.pathname.replace(/\/+$/, "")}`

export function rememberServerPreviewOrigin(proxyUrl: string, port: number): void {
  try {
    proxyBases.set(baseOf(new URL(proxyUrl)), port)
  } catch {
    /* not a URL */
  }
}

/** A webview address on a local preview proxy → the logical `http://localhost:<port>/...`; anything else unchanged. */
export function toLogicalPreviewUrl(url: string): string {
  try {
    const parsed = new URL(url)
    for (const [base, port] of proxyBases) {
      const prefix = new URL(base).pathname.replace(/\/+$/, "")
      if (parsed.origin !== new URL(base).origin) continue
      if (prefix !== "" && parsed.pathname !== prefix && !parsed.pathname.startsWith(`${prefix}/`)) continue
      const rest = parsed.pathname.slice(prefix.length) || "/"
      return logicalPreviewUrl(port, `${rest}${parsed.search}${parsed.hash}`)
    }
    return url
  } catch {
    return url
  }
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "[::1]"])

/** The server port a logical address points at (loopback with an explicit port); null for other sites. */
export function serverPreviewPort(logicalUrl: string): number | null {
  try {
    const url = new URL(logicalUrl)
    if (url.protocol !== "http:" || !LOOPBACK_HOSTS.has(url.hostname) || !url.port) return null
    const port = Number(url.port)
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null
  } catch {
    return null
  }
}

/** The logical address's path on the proxy origin. */
export function proxiedPreviewUrl(logicalUrl: string, proxyUrl: string): string {
  const logical = new URL(logicalUrl)
  const base = new URL(proxyUrl)
  // A proxy under a path (the web build) keeps its prefix; an origin has none.
  const prefix = base.pathname.replace(/\/+$/, "")
  return new URL(`${prefix}${logical.pathname}${logical.search}${logical.hash}`, base).toString()
}
