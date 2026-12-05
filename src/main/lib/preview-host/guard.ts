/**
 * The preview's webview is a window onto untrusted pages inside a privileged app window (that window runs
 * without a sandbox for electron-trpc), so the host decides what a <webview> may be, not the renderer's markup:
 *
 *  - `will-attach-webview` strips the preload, forces a locked-down webPreferences set, accepts only the project's
 *    own session partition and only http(s)/blank sources, and drops `allowpopups`;
 *  - each approved guest gets a policy: no navigation to other schemes (also after redirects and in frames),
 *    `window.open` stays in the tab for loopback and asks before opening other sites in the browser,
 *    no permission prompts and no downloads.
 */
import { isPreviewPartition } from "../../../shared/preview-host"
import { isGuestUrlAllowed, windowOpenDecision } from "./urls"

export { isPreviewPartition, previewPartition } from "../../../shared/preview-host"

export interface AttachParams {
  src?: string
  partition?: string
  allowpopups?: unknown
  preload?: unknown
  [key: string]: unknown
}

export type AttachDecision = { ok: true } | { ok: false; reason: "partition" | "src" }

/** Mutates `webPreferences` and `params` into the locked-down shape; says whether the webview may attach at all. */
export function hardenWebviewAttach(webPreferences: Record<string, unknown>, params: AttachParams): AttachDecision {
  delete webPreferences.preload
  delete webPreferences.preloadURL
  delete params.preload
  delete params.allowpopups
  delete params.disablewebsecurity
  webPreferences.nodeIntegration = false
  webPreferences.nodeIntegrationInSubFrames = false
  webPreferences.nodeIntegrationInWorker = false
  webPreferences.contextIsolation = true
  webPreferences.sandbox = true
  webPreferences.webSecurity = true
  webPreferences.allowRunningInsecureContent = false
  webPreferences.enableBlinkFeatures = ""
  webPreferences.webviewTag = false
  webPreferences.navigateOnDragDrop = false
  if (!isPreviewPartition(params.partition)) return { ok: false, reason: "partition" }
  if (params.src !== undefined && params.src !== "" && !isGuestUrlAllowed(params.src)) return { ok: false, reason: "src" }
  return { ok: true }
}

/** A tab's guest: only guests that passed `hardenWebviewAttach` may be driven by the host. */
const approvedGuests = new Set<number>()
export const isApprovedGuest = (id: number): boolean => approvedGuests.has(id)
export const approveGuest = (id: number): void => void approvedGuests.add(id)
export const forgetGuest = (id: number): void => void approvedGuests.delete(id)

interface EventLike {
  preventDefault(): void
  url?: string
}
export interface GuestLike {
  id: number
  on(event: string, listener: (...args: any[]) => void): unknown
  setWindowOpenHandler(handler: (details: { url: string }) => { action: "deny" }): void
  loadURL(url: string): Promise<unknown> | void
  isDestroyed(): boolean
}
export interface SessionLike {
  setPermissionRequestHandler(handler: (...args: any[]) => void): void
  setPermissionCheckHandler(handler: () => boolean): void
  on(event: "will-download", listener: (event: { preventDefault(): void }) => void): unknown
}
export interface GuardDeps {
  /** Ask the owner, then open the address in the system browser. */
  confirmAndOpenExternal(url: string): void
}

const guardedSessions = new WeakSet<object>()

/** Permission prompts and downloads of the preview's session: refused, once per session. */
export function guardPreviewSession(session: SessionLike): void {
  if (guardedSessions.has(session)) return
  guardedSessions.add(session)
  session.setPermissionRequestHandler((_wc: unknown, permission: string, callback: (granted: boolean) => void) => callback(permission === "clipboard-sanitized-write"))
  session.setPermissionCheckHandler(() => false)
  session.on("will-download", (event) => event.preventDefault())
}

/** Navigation and popup policy of one guest. */
export function installGuestPolicy(guest: GuestLike, deps: GuardDeps): void {
  const blockUnlessAllowed = (event: EventLike) => {
    if (event.url && !isGuestUrlAllowed(event.url)) event.preventDefault()
  }
  guest.on("will-navigate", blockUnlessAllowed)
  guest.on("will-redirect", blockUnlessAllowed)
  guest.on("will-frame-navigate", blockUnlessAllowed)
  guest.setWindowOpenHandler(({ url }) => {
    const decision = windowOpenDecision(url)
    if (decision === "same-tab") {
      // After the handler returns, so the opener's script finishes first
      setTimeout(() => {
        if (!guest.isDestroyed()) void guest.loadURL(url)
      }, 0)
    } else if (decision === "confirm-external") {
      deps.confirmAndOpenExternal(url)
    }
    return { action: "deny" }
  })
}
