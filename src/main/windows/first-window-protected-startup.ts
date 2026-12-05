import type { BrowserWindow } from "electron"
import { startsHidden } from "../lib/login-item"

type Unavailable = "load-failed" | "window-closed" | "timeout" | "cancelled" | "initialization-failed"

/** Optional native secret prompts must not overtake the first renderer load/paint. */
export async function startProtectedServicesAfterFirstPaint(options: {
  window: BrowserWindow
  signal: AbortSignal
  initialize(isCancelled: () => boolean): Promise<void>
  onUnavailable(reason: Unavailable, error?: unknown): void
}): Promise<void> {
  const window = options.window
  if (options.signal.aborted) { options.onUnavailable("cancelled"); return }
  if (window.isDestroyed()) { options.onUnavailable("window-closed"); return }
  const contents = window.webContents
  const isCancelled = () => options.signal.aborted || window.isDestroyed()
  const readiness = await new Promise<"ready" | Unavailable>(resolve => {
    if (window.isDestroyed()) { resolve("window-closed"); return }
    let loaded = false, painted = false, settled = false
    const finish = (result: "ready" | Unavailable) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      window.removeListener("ready-to-show", onPaint)
      window.removeListener("closed", onClosed)
      contents.removeListener("did-finish-load", onLoad)
      contents.removeListener("did-fail-load", onFailure)
      contents.removeListener("destroyed", onClosed)
      options.signal.removeEventListener("abort", onAbort)
      resolve(result)
    }
    // Started hidden at login: no window will paint, and the disks must still come up.
    const onLoad = () => { loaded = true; if (painted || startsHidden()) finish("ready") }
    const onPaint = () => { painted = true; if (loaded) finish("ready") }
    const onClosed = () => finish("window-closed")
    const onAbort = () => finish("cancelled")
    const onFailure = (_event: unknown, _code: number, _description: string, _url: string, isMainFrame: boolean) => {
      if (isMainFrame !== false) finish("load-failed")
    }
    const timeout = setTimeout(() => finish("timeout"), 15_000)
    window.on("ready-to-show", onPaint)
    window.on("closed", onClosed)
    contents.on("did-finish-load", onLoad)
    contents.on("did-fail-load", onFailure)
    contents.on("destroyed", onClosed)
    options.signal.addEventListener("abort", onAbort, { once: true })
  })
  if (readiness !== "ready") { options.onUnavailable(readiness); return }
  // Let the load/ready handlers, including the native show(), finish first.
  await new Promise<void>(resolve => setTimeout(resolve, 0))
  if (isCancelled()) { options.onUnavailable(options.signal.aborted ? "cancelled" : "window-closed"); return }
  try { await options.initialize(isCancelled) }
  catch (error) { options.onUnavailable("initialization-failed", error) }
}
