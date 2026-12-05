/**
 * Electron half of the preview webview hardening (the rules are in src/main/lib/preview-host/guard.ts):
 * `will-attach-webview` on the app window, the per-guest policy once a webview attached, the guest's session
 * (refused permissions and downloads, the demo network block) and the preview registry the renderer attaches to.
 */
import { BrowserWindow, dialog, session, shell, webContents, type Session } from "electron"
import { tm } from "../lib/i18n"
import { installDemoNetworkBlock } from "../lib/demo/network-block"
import {
  approveGuest,
  forgetGuest,
  guardPreviewSession,
  hardenWebviewAttach,
  installGuestPolicy,
  installPreviewRegistry,
} from "../lib/preview-host"
import { isDemoMode } from "../../shared/demo-mode"
import { installPreviewSnapper } from "./preview-snapper"

const demoBlocked = new WeakSet<Session>()

export function installPreviewWebviewGuard(window: BrowserWindow): void {
  installPreviewRegistry((id) => webContents.fromId(id) ?? null, process.platform === "darwin")
  installPreviewSnapper()

  window.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    const decision = hardenWebviewAttach(webPreferences as Record<string, unknown>, params as Record<string, unknown>)
    if (!decision.ok) {
      console.warn(`[preview] refused a webview (${decision.reason})`)
      event.preventDefault()
      return
    }
    const partition = session.fromPartition(String(params.partition))
    guardPreviewSession(partition as unknown as Parameters<typeof guardPreviewSession>[0])
    if (isDemoMode() && !demoBlocked.has(partition)) {
      demoBlocked.add(partition)
      installDemoNetworkBlock([partition])
    }
  })

  window.webContents.on("did-attach-webview", (_event, guest) => {
    approveGuest(guest.id)
    guest.once("destroyed", () => forgetGuest(guest.id))
    installGuestPolicy(guest, {
      confirmAndOpenExternal: (url) => {
        if (window.isDestroyed()) return
        void dialog
          .showMessageBox(window, {
            type: "question",
            buttons: [tm("srvMisc.previewHost.openExternalCancel"), tm("srvMisc.previewHost.openExternalOpen")],
            defaultId: 0,
            cancelId: 0,
            message: tm("srvMisc.previewHost.openExternalTitle"),
            detail: tm("srvMisc.previewHost.openExternalDetail", { url: url.slice(0, 300) }),
          })
          .then(({ response }) => {
            if (response === 1) void shell.openExternal(url).catch(() => {})
          })
      },
    })
  })
}
