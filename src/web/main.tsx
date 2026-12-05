/**
 * Entry of the web build (vite.web.config.ts). Order matters:
 *   1. login (the page before the app), then the session singletons
 *   2. window.desktopApi shim and the gora-asset:// bridge, BEFORE the renderer evaluates a single module
 *   3. the renderer's own entry (src/renderer/main.tsx), whose `lib/trpc` is swapped for ./trpc.ts: it resolves the runtime
 *      target (`runtimeTarget.getTarget` is answered by ./target.ts), then imports App
 *   4. the server events bridge (runtime.events -> desktopApi.on*)
 */
import "./web.css"
import { ensureLogin } from "./login"
import { startWebRuntime, eventHub } from "./runtime"
import { installDesktopApiShim } from "./desktop-api"
import { installAssetBridge } from "./assets"
import { installWebFiles } from "./files"
import { tickets } from "./tickets"
import { startWebEvents } from "./events"
import { getLogin } from "./session"
import { startPwa } from "./pwa/register"

declare const __GORA_WEB_VERSION__: string

async function start(): Promise<void> {
  startPwa()
  const login = await ensureLogin()
  startWebRuntime(login)
  installDesktopApiShim({ hub: eventHub, version: __GORA_WEB_VERSION__ })
  // Elements load assets by a read ticket in the URL (Range for video); a server without tickets falls back to blob URLs.
  await tickets().readTicket().catch(() => undefined)
  installAssetBridge({ getLogin, tickets: tickets().readTicketNow() ? tickets() : undefined })
  installWebFiles()
  await import("../renderer/main")
  const { trpcUntypedClient } = await import("../renderer/lib/trpc")
  startWebEvents(trpcUntypedClient as never, eventHub)
}

void start().catch((error) => {
  console.error("[web] start failed:", error)
  const root = document.getElementById("root")
  if (root) root.textContent = `Gora: ${error instanceof Error ? error.message : String(error)}`
})
