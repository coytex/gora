/**
 * The desktop's redirect address for a plugin sign-in: `http://127.0.0.1:21321/callback`. A listener that exists only while a sign-in
 * is open: it binds the loopback interface alone, answers GET /callback only, hands `code` and `state` to `onCode` (the hub here, or the
 * relay to the server: `plugins.authComplete`), shows the static page and closes itself after the first callback or ten minutes.
 */
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { sendCallbackPage } from "./callback-page"

export const LOOPBACK_PORT = 21321

export interface Loopback { port: number; close(): Promise<void> }

export async function startLoopbackCallback(options: { port?: number; onCode(input: { code: string; state: string }): Promise<void>; onError?(input: { state: string; error: string }): void; ttlMs?: number }): Promise<Loopback> {
  let closed = false
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "", "http://127.0.0.1")
    if (req.method !== "GET" || url.pathname !== "/callback") { res.writeHead(404, { "cache-control": "no-store" }); res.end(); return }
    const state = url.searchParams.get("state") ?? "", code = url.searchParams.get("code") ?? ""
    if (!state || state.length > 200) return sendCallbackPage(res, 400, false)
    if (url.searchParams.get("error") || !code || code.length > 4000) { options.onError?.({ state, error: "the provider refused" }); sendCallbackPage(res, 400, false); return }
    // Only a callback whose state matched a pending flow ends the listener; a stray request from any local program does not.
    try { await options.onCode({ code, state }) } catch { sendCallbackPage(res, 400, false); return }
    sendCallbackPage(res, 200, true)
    void close()
  })
  const close = async () => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    await new Promise<void>((resolve) => { server.close(() => resolve()); setTimeout(() => { server.closeAllConnections?.() }, 500).unref?.() })
  }
  const timer = setTimeout(() => { void close() }, options.ttlMs ?? 10 * 60_000)
  timer.unref?.()
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(options.port ?? LOOPBACK_PORT, "127.0.0.1", resolve) }).catch((error) => { clearTimeout(timer); throw error })
  return { port: (server.address() as AddressInfo).port, close }
}
