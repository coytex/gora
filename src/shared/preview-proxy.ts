/**
 * Server-routed preview of dev servers (the dock's «Превью» on a server target).
 *
 * A dev server an agent or a terminal starts runs on the Gora server, inside the
 * server's container; its port is not published anywhere. The server proxies
 * `/preview/<port>/<path>` (HTTP and WebSocket upgrades) to that port on its own
 * loopback (src/server/preview-http.ts), for device tokens whose role holds the
 * projects area and only for project ports (src/main/lib/preview/preview-ports.ts).
 *
 * The desktop does not load `/preview/<port>/` directly: dev servers assume they
 * live at `/` (`/_next/...`, `/@vite/client`, root-relative links, cookies on
 * `Path=/`). Its main process runs one small HTTP+WS proxy per server port on
 * 127.0.0.1 (src/main/server-connection/preview-proxy.ts) that forwards every
 * request to `/preview/<port>/` with the device token, so the page sees itself
 * at the root of its own origin. That proxy asks for `PREVIEW_MODE_ROOT`: the
 * server then rewrites redirects to root-relative paths and leaves paths and
 * HTML alone. Without it (a direct request) the server answers in prefix mode
 * and rewrites redirects, cookie paths and root-relative HTML links under
 * `/preview/<port>/`.
 */

export const PREVIEW_HTTP_PREFIX = "/preview"

/** Request header the desktop proxy sends: it serves the port at the root of its own origin. */
export const PREVIEW_MODE_HEADER = "x-gora-preview-mode"
export const PREVIEW_MODE_ROOT = "root"

/**
 * The page's own `Authorization` header. The hop to the server carries the device
 * token in `Authorization`, so the desktop and phone proxies move the page's value
 * here and the server puts it back for the dev server (apps that keep a Bearer
 * token in the page got 401 on every request after login).
 */
export const PREVIEW_SITE_AUTHORIZATION_HEADER = "x-gora-preview-authorization"

/**
 * Reason phrases of the server's own refusals. The webview reports the status
 * line of a navigation (`did-navigate` → `httpStatusText`), so the preview can
 * tell "nothing listens on that port" from the app's own 502.
 */
export const PREVIEW_STATUS_UNAVAILABLE = "Gora Preview Not Listening"
export const PREVIEW_STATUS_REFUSED = "Gora Preview Port Refused"

export const PREVIEW_MIN_PORT = 1024
export const PREVIEW_MAX_PORT = 65535

/** `/preview/<port>` or `/preview/<port>/<rest>`: the port and the upstream path (always starting with "/"); null otherwise. */
export function parsePreviewPath(pathname: string): { port: number; rest: string | null } | null {
  const match = /^\/preview\/(\d{1,5})(\/.*)?$/.exec(pathname)
  if (!match) return null
  const port = Number(match[1])
  if (!Number.isInteger(port) || port < 1 || port > PREVIEW_MAX_PORT || String(port) !== match[1]) return null
  return { port, rest: match[2] ?? null }
}

/** The address a server preview is remembered and shown by: the dev server's own view of itself. */
export function logicalPreviewUrl(port: number, pathAndQuery = "/"): string {
  return `http://localhost:${port}${pathAndQuery.startsWith("/") ? pathAndQuery : `/${pathAndQuery}`}`
}
