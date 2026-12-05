/**
 * Settings of the web module (browser access to this server), all from the environment so a plain server stays as it was:
 *
 *   GORA_WEB_ENABLED=1       serve the web app at /app and the browser login at /web/* (default off: nothing below is mounted)
 *   GORA_WEB_ROOT            the built web app (default: `web` beside the server bundle)
 *   GORA_WEB_ORIGINS         comma list of exact origins a browser may use (https://name.tailnet.ts.net); loopback origins are
 *                            accepted on their own while the request itself came to a loopback host (dev, SSH tunnel)
 *   GORA_WEB_TRUST_PROXY=1   read the client address from X-Forwarded-For (last hop) when the peer is a loopback or private
 *                            address: `tailscale serve`, Caddy, a Docker bridge. Without it every client is the peer.
 *   GORA_WEB_HSTS=1          always send Strict-Transport-Security (it is also sent when a trusted proxy says the request was https)
 */
import { join } from "node:path"

export interface WebConfig {
  enabled: boolean
  root: string
  origins: readonly string[]
  trustProxy: boolean
  hsts: boolean
}

const truthy = (value: string | undefined): boolean => value !== undefined && /^(1|true|yes|on)$/i.test(value.trim())

/** `https://Host:443/path` -> `https://host`; null when it is not an http(s) origin. */
export function canonicalOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim())
    if (url.protocol !== "https:" && url.protocol !== "http:") return null
    return url.origin
  } catch {
    return null
  }
}

export function webConfigFromEnv(env: NodeJS.ProcessEnv, bundleDir: string): WebConfig {
  const origins = (env.GORA_WEB_ORIGINS ?? "")
    .split(",")
    .map((entry) => canonicalOrigin(entry))
    .filter((entry): entry is string => entry !== null)
  return {
    enabled: truthy(env.GORA_WEB_ENABLED),
    root: env.GORA_WEB_ROOT?.trim() || join(bundleDir, "web"),
    origins: [...new Set(origins)],
    trustProxy: truthy(env.GORA_WEB_TRUST_PROXY),
    hsts: truthy(env.GORA_WEB_HSTS),
  }
}

/** `127.0.0.1`, `localhost`, `[::1]` with or without a port. */
export function isLoopbackHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false
  const host = hostHeader.trim().toLowerCase()
  const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.replace(/:\d+$/, "")
  return name === "127.0.0.1" || name === "localhost" || name === "[::1]" || name.endsWith(".localhost")
}
