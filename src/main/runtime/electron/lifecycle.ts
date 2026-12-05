import { app, ipcMain, net, powerMonitor } from "electron"
import { BOARD_NETWORK_STATE_CHANNEL } from "../../../shared/board-sync-events"
import { createShutdownRegistry, type LifecycleController } from "../lifecycle"

/**
 * Electron implementation of Lifecycle. Each method reproduces the direct
 * `electron` call it replaces (boards/remote-sync-runtime network + resume
 * listeners, `restartApp`, debug `isDefaultProtocolClient`), so the
 * desktop keeps today's behavior exactly.
 */
export function createElectronLifecycle(): LifecycleController {
  const registry = createShutdownRegistry()

  return {
    ...registry,

    requestShutdown(reason) {
      console.log(`[App] Shutdown requested: ${reason}`)
      app.quit()
    },

    relaunch() {
      app.relaunch()
      app.quit()
    },

    onPowerResume(fn) {
      const listener = () => fn()
      powerMonitor.on("resume", listener)
      return () => {
        powerMonitor.removeListener("resume", listener)
      }
    },

    onNetworkStateChanged(fn) {
      // The renderer reports navigator.onLine transitions over this channel.
      const listener = (_event: Electron.IpcMainEvent, online: boolean) => {
        fn(Boolean(online))
      }
      ipcMain.on(BOARD_NETWORK_STATE_CHANNEL, listener)
      return () => {
        ipcMain.removeListener(BOARD_NETWORK_STATE_CHANNEL, listener)
      }
    },

    isNetworkOnline() {
      return net.isOnline()
    },

    isDefaultProtocolClient(scheme, execPath, args) {
      // Keep the exact call shapes: the 3-argument form is only for
      // `process.defaultApp` (running from the electron binary in dev).
      return execPath !== undefined
        ? app.isDefaultProtocolClient(scheme, execPath, args ?? [])
        : app.isDefaultProtocolClient(scheme)
    },
  }
}
