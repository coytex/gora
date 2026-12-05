import type { BrowserWindow, IpcMainInvokeEvent } from "electron"
import type { SecretStorageStatus } from "../../shared/secret-storage"
import { assertExecutorOwnerSender } from "./mac-executor/ipc"
import { writeFallbackConsent } from "../runtime/electron/secret-fallback"

type IpcMainLike = Pick<Electron.IpcMain, "handle" | "removeHandler">

export const SECRETS_STATUS_CHANNEL = "secrets:status"
export const SECRETS_ENABLE_FALLBACK_CHANNEL = "secrets:enable-fallback"

export interface SecretStorageIpcOptions {
  ipcMain: IpcMainLike
  app: { getAppPath(): string; isPackaged: boolean; getPath(name: "userData"): string }
  getWindow: () => BrowserWindow | null
  devRendererUrl?: string
  /** The Electron secret store's `status()`. */
  status: () => SecretStorageStatus
}

/**
 * The window asks where secrets are kept and, on a Linux desktop without a keyring, agrees to the file fallback.
 * Only the app's own main frame may ask (same check as the other owner IPC); consent is written here and nowhere else.
 */
export function registerSecretStorageIpc(options: SecretStorageIpcOptions): () => void {
  const check = (event: unknown) => assertExecutorOwnerSender(event as IpcMainInvokeEvent, options.getWindow(), { appPath: options.app.getAppPath(), packaged: options.app.isPackaged, ...(options.devRendererUrl ? { devRendererUrl: options.devRendererUrl } : {}) })
  options.ipcMain.handle(SECRETS_STATUS_CHANNEL, event => { check(event); return options.status() })
  options.ipcMain.handle(SECRETS_ENABLE_FALLBACK_CHANNEL, event => {
    check(event)
    const before = options.status()
    if (!before.fallbackOffered) return before
    writeFallbackConsent(options.app.getPath("userData"))
    return options.status()
  })
  return () => { options.ipcMain.removeHandler(SECRETS_STATUS_CHANNEL); options.ipcMain.removeHandler(SECRETS_ENABLE_FALLBACK_CHANNEL) }
}
