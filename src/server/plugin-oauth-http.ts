/**
 * `GET /plugin-oauth/callback?code&state`: where a plugin's OAuth provider sends the owner's browser back to (web and mobile; the
 * desktop app has its own loopback address). It is unauthenticated on purpose - the browser carries no Gora session on a cross-site
 * redirect (the cookie is SameSite=Strict) - so the stored `state` is the only credential: at least 128 random bits, bound to the
 * plugin, the server, the PKCE verifier and this redirect address, used once, valid ten minutes (gora-plugins/hub/flows.ts).
 *
 * The page it answers is static and echoes nothing from the request; it is never cached, sends no referrer, and the code is never
 * logged. Requests are rate limited.
 */
import type { IncomingMessage, ServerResponse } from "node:http"
import { getPluginHub, type PluginHub } from "../main/lib/gora-plugins/hub/hub"
import { sendCallbackPage } from "../main/lib/gora-plugins/hub/callback-page"
import { WEB_CALLBACK_PATH } from "../main/lib/gora-plugins/hub/hub"

export const PLUGIN_OAUTH_PREFIX = "/plugin-oauth"

export function createPluginOAuthHandler(options: { hub?: () => PluginHub; now?: () => number; clientIp?: (req: IncomingMessage) => string } = {}) {
  const now = options.now ?? Date.now
  // Per address: a flood from one place cannot lock the owner's own callback out.
  const windows = new Map<string, { start: number; count: number }>()
  // Only failed callbacks (no or wrong state, refused, rejected) count: the owner's own good callback is never limited.
  const limited = (ip: string) => {
    const w = windows.get(ip)
    return !!w && now() - w.start <= 60_000 && w.count >= 30
  }
  const failed = (ip: string) => {
    const t = now()
    if (windows.size > 2000) for (const [key, w] of windows) if (t - w.start > 60_000) windows.delete(key)
    let w = windows.get(ip)
    if (!w || t - w.start > 60_000) { w = { start: t, count: 0 }; windows.set(ip, w) }
    w.count++
  }
  const send = (res: ServerResponse, status: number, body: boolean) => sendCallbackPage(res, status, body)
  return async (req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> => {
    if (pathname !== WEB_CALLBACK_PATH || req.method !== "GET") { res.writeHead(404, { "cache-control": "no-store" }); res.end(); return }
    const ip = options.clientIp?.(req) ?? req.socket?.remoteAddress ?? "?"
    if (limited(ip)) { res.writeHead(429, { "cache-control": "no-store", "retry-after": "60" }); res.end(); return }
    const url = new URL(req.url ?? "", "http://localhost")
    const state = url.searchParams.get("state") ?? ""
    const code = url.searchParams.get("code") ?? ""
    const hub = (options.hub ?? getPluginHub)()
    if (!state || state.length > 200) { failed(ip); return send(res, 400, false) }
    if (url.searchParams.get("error") || !code || code.length > 4000) { failed(ip); hub.failAuth({ state, error: "the provider refused" }); return send(res, 400, false) }
    try {
      await hub.completeAuth({ code, state })
      send(res, 200, true)
    } catch {
      failed(ip)
      send(res, 400, false)
    }
  }
}
