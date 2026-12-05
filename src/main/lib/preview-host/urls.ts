/**
 * Addresses in the preview host: what a guest page may navigate to, what an agent may open later, how the
 * logical `http://localhost:<port>` address maps to this Mac's local proxy, and what is removed from an
 * address before it reaches a log (token-like query values, credentials).
 */
import { logicalPreviewUrl } from "../../../shared/preview-proxy"

const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1"])

/** localhost or 127.0.0.1 (not 0.0.0.0, and `[::1]` only after a review). */
export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_NAMES.has(hostname.toLowerCase())
}

/** What a guest page may be on at all: http, https and the blank page. Never file:, javascript:, gora-asset: or custom schemes. */
export function isGuestUrlAllowed(raw: string): boolean {
  if (raw === "about:blank") return true
  try {
    const url = new URL(raw)
    return url.protocol === "http:" || url.protocol === "https:"
  } catch {
    return false
  }
}

/** The ports the owner's project exposes decide what an agent may open (step 2); anything else on loopback is refused. */
export function isAgentUrlAllowed(raw: string, allowedPorts: ReadonlySet<number>): boolean {
  try {
    const url = new URL(raw)
    if (url.protocol !== "http:" && url.protocol !== "https:") return false
    if (!isLoopbackHost(url.hostname) || !url.port) return false
    return allowedPorts.has(Number(url.port))
  } catch {
    return false
  }
}

/** What `window.open` from a guest page does: loopback opens in the same tab, other sites ask first, the rest is dropped. */
export function windowOpenDecision(raw: string): "same-tab" | "confirm-external" | "deny" {
  try {
    const url = new URL(raw)
    if (url.protocol !== "http:" && url.protocol !== "https:") return "deny"
    return isLoopbackHost(url.hostname) ? "same-tab" : "confirm-external"
  } catch {
    return "deny"
  }
}

const SECRET_NAME = /(^|[_-])(token|key|secret|auth|code|sig|signature|password|passwd|pwd|session|jwt|bearer)([_-]|$)|token|secret|apikey|credential/i

function redactParams(params: URLSearchParams): boolean {
  let changed = false
  for (const name of [...params.keys()]) {
    if (SECRET_NAME.test(name)) {
      params.set(name, "***")
      changed = true
    }
  }
  return changed
}

/** An address for a log: credentials removed, the values of token-like query and fragment parameters replaced. */
export function redactUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return raw
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return raw
  url.username = ""
  url.password = ""
  redactParams(url.searchParams)
  if (url.hash.includes("=")) {
    const fragment = new URLSearchParams(url.hash.slice(1))
    if (redactParams(fragment)) url.hash = fragment.toString().replace(/%2A/g, "*")
  }
  return url.toString().replace(/%2A/g, "*")
}

/** Every address inside free text (a console message, a stack) goes through `redactUrl`. */
export function redactText(text: string): string {
  return text.replace(/https?:\/\/[^\s'"<>)\]]+/g, (match) => redactUrl(match))
}

const HEADER_ALLOW = new Set(["content-type", "content-length", "cache-control", "location"])

/**
 * The few response headers worth showing. An allowlist, so a new secret-carrying header is dropped by default;
 * `authorization`, `cookie` and `set-cookie` are never on it.
 */
export function filterHeaders(headers: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers ?? {})) {
    const key = name.toLowerCase()
    if (!HEADER_ALLOW.has(key) || typeof value !== "string") continue
    out[key] = key === "location" ? redactUrl(value) : value.slice(0, 300)
  }
  return out
}

/**
 * The logical address (`http://localhost:<port>/...`, the dev server's own view of itself) against the local
 * proxy origin the webview really loads on a server target. Everything that leaves the host (console, network,
 * pick results, screenshots' captions) passes `toLogical`; everything that goes into the page passes `toProxy`.
 */
export class UrlMapper {
  private proxyOrigin: string | null = null
  private port: number | null = null

  set(proxyOrigin: string | null, port: number | null): void {
    this.proxyOrigin = null
    this.port = null
    if (!proxyOrigin || port === null) return
    try {
      this.proxyOrigin = new URL(proxyOrigin).origin
      this.port = port
    } catch {
      /* not a URL: no mapping */
    }
  }

  toLogical(raw: string): string {
    if (!this.proxyOrigin || this.port === null) return raw
    try {
      const url = new URL(raw)
      if (url.origin !== this.proxyOrigin) return raw
      return logicalPreviewUrl(this.port, `${url.pathname}${url.search}${url.hash}`)
    } catch {
      return raw
    }
  }

  /** Free text: every occurrence of the proxy origin becomes the logical one. */
  textToLogical(text: string): string {
    if (!this.proxyOrigin || this.port === null) return text
    return text.split(this.proxyOrigin).join(`http://localhost:${this.port}`)
  }

  toProxy(raw: string): string {
    if (!this.proxyOrigin || this.port === null) return raw
    try {
      const url = new URL(raw)
      if (!isLoopbackHost(url.hostname) || Number(url.port) !== this.port) return raw
      return new URL(`${url.pathname}${url.search}${url.hash}`, this.proxyOrigin).toString()
    } catch {
      return raw
    }
  }
}
