import { PreviewRegistry } from "./registry"
import type { GuestWebContents } from "./host"

export { PreviewHost, hotkeyAction } from "./host"
export type { GuestWebContents, PreviewHotkeyAction } from "./host"
export { PreviewRegistry } from "./registry"
export type { HostEvent } from "./registry"
export { approveGuest, forgetGuest, guardPreviewSession, hardenWebviewAttach, installGuestPolicy, isApprovedGuest, isPreviewPartition, previewPartition } from "./guard"

let registry: PreviewRegistry | null = null

/**
 * Called once by the Electron entry (src/main/index.ts). Not imported from `electron` here: this module is also
 * reachable from the server bundle, which has no Electron and no preview webview.
 */
export function installPreviewRegistry(resolve: (id: number) => GuestWebContents | null, isMac: boolean): PreviewRegistry {
  registry ??= new PreviewRegistry(resolve, isMac)
  return registry
}

/** The desktop's preview registry; null on a server and before the app is ready. */
export function getPreviewRegistry(): PreviewRegistry | null {
  return registry
}
