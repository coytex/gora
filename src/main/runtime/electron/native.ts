import {
  BrowserWindow,
  Notification,
  clipboard,
  dialog,
  nativeImage,
  shell,
  type OpenDialogOptions,
  type OpenDialogReturnValue,
} from "electron"
import { existsSync } from "node:fs"
import { join } from "node:path"
import type { DialogWindowId, NativeOps } from "../native"

/**
 * Parent window for a dialog, following `DialogWindowId`. Replaces the
 * `ctx.getWindow?.() ?? BrowserWindow.getFocusedWindow()` and
 * `getFocusedWindow() ?? getAllWindows()[0]` lookups at the former call sites.
 */
function resolveParentWindow(windowId: DialogWindowId): BrowserWindow | undefined {
  if (windowId === undefined) return undefined
  if (typeof windowId === "number") {
    const requested = BrowserWindow.fromId(windowId)
    if (requested && !requested.isDestroyed()) return requested
  }
  return (
    BrowserWindow.getFocusedWindow() ??
    BrowserWindow.getAllWindows().find((window) => !window.isDestroyed()) ??
    undefined
  )
}

/**
 * macOS needs the window focused before a sheet is attached (first-launch
 * timing issue), so focus it and give the OS a moment, as the project pickers
 * always did.
 */
async function focusBeforeDialog(window: BrowserWindow | undefined): Promise<void> {
  if (!window || window.isFocused()) return
  console.log("[native] Window not focused, focusing before dialog...")
  window.focus()
  await new Promise((resolve) => setTimeout(resolve, 100))
}

async function showOpenDialog(
  windowId: DialogWindowId,
  options: OpenDialogOptions,
): Promise<OpenDialogReturnValue> {
  const parent = resolveParentWindow(windowId)
  await focusBeforeDialog(parent)
  return parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options)
}

/**
 * Electron implementation of NativeOps: delegates to dialog/shell/clipboard/
 * Notification exactly as the call sites it replaces did.
 */
export function createElectronNativeOps(): NativeOps {
  return {
    async pickFiles(opts) {
      const result = await showOpenDialog(opts.windowId, {
        properties: opts.multiple ? ["openFile", "multiSelections"] : ["openFile"],
        ...(opts.title !== undefined && { title: opts.title }),
        ...(opts.buttonLabel !== undefined && { buttonLabel: opts.buttonLabel }),
        ...(opts.filters !== undefined && { filters: opts.filters }),
      })
      if (result.canceled || result.filePaths.length === 0) return null
      return result.filePaths
    },

    async pickDirectory(opts) {
      const result = await showOpenDialog(opts.windowId, {
        properties: opts.createDirectory
          ? ["openDirectory", "createDirectory"]
          : ["openDirectory"],
        ...(opts.title !== undefined && { title: opts.title }),
        ...(opts.buttonLabel !== undefined && { buttonLabel: opts.buttonLabel }),
        ...(opts.defaultPath !== undefined && { defaultPath: opts.defaultPath }),
      })
      if (result.canceled || !result.filePaths[0]) return null
      return result.filePaths[0]
    },

    async saveFile(opts) {
      const parent = resolveParentWindow(opts.windowId)
      await focusBeforeDialog(parent)
      const options = {
        defaultPath: opts.defaultPath,
        ...(opts.filters !== undefined && { filters: opts.filters }),
      }
      const result = parent
        ? await dialog.showSaveDialog(parent, options)
        : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) return null
      return result.filePath
    },

    async openExternal(url) {
      await shell.openExternal(url)
    },

    async openPath(path) {
      // shell.openPath resolves with an error message ("" on success).
      const error = await shell.openPath(path)
      if (error) throw new Error(error)
    },

    async showItemInFolder(path) {
      shell.showItemInFolder(path)
    },

    async trash(path) {
      await shell.trashItem(path)
    },

    async clipboardWrite(text) {
      clipboard.writeText(text)
    },

    async notify({ title, body }) {
      if (!Notification.isSupported()) {
        console.warn("[Main] Notifications not supported on this system")
        return
      }
      // On macOS, the app icon is used automatically — no custom icon needed.
      // On Windows, use .ico; on Linux, use .png.
      let icon: Electron.NativeImage | undefined
      if (process.platform !== "darwin") {
        const ext = process.platform === "win32" ? "icon.ico" : "icon.png"
        const iconPath = join(__dirname, "../../build", ext)
        icon = existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : undefined
      }
      new Notification({
        title,
        body,
        ...(icon && { icon }),
        ...(process.platform === "win32" && { silent: false }),
      }).show()
    },
  }
}
