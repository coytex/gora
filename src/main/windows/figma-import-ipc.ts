/**
 * The window's door to the Gora Export plugin receiver (src/main/lib/figma-receiver): start it, stop it, and hear what arrived.
 * Only the app's own pages may call; the received file goes back to the window that started the receiver, which hands it to the
 * server (the import inbox), so the desktop app itself writes nothing to disk.
 */
import { app, ipcMain, shell, type IpcMainInvokeEvent, type WebContents } from "electron"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { createFigmaReceiver, type FigmaReceiver } from "../lib/figma-receiver"

export const FIGMA_IMPORT_CHANNELS = { start: "figma-import:start", stop: "figma-import:stop", received: "figma-import:received", closed: "figma-import:closed", revealPlugin: "figma-import:reveal-plugin" } as const

let registered = false
let receiver: FigmaReceiver | null = null
let owner: WebContents | null = null

function isAppPage(event: IpcMainInvokeEvent): boolean {
  try {
    const url = new URL(event.sender.getURL())
    if (url.protocol === "file:") return true
    // in development only the dev renderer's own origin, never any other local page (a preview of the user's project, say)
    const dev = process.env.ELECTRON_RENDERER_URL
    return !!dev && url.origin === new URL(dev).origin
  } catch { return false }
}

const tell = (channel: string, payload: unknown) => { if (owner && !owner.isDestroyed()) owner.send(channel, payload) }

/** The plugin folder (manifest.json and dist/): in the packaged app under resources, in development in the repository. */
export function figmaPluginDir(): string {
  return app.isPackaged ? join(process.resourcesPath, "figma-plugin") : join(app.getAppPath(), "packages", "figma-plugin")
}

export function registerFigmaImportIPC(): void {
  if (registered) return
  registered = true
  ipcMain.handle(FIGMA_IMPORT_CHANNELS.start, async (event) => {
    if (!isAppPage(event)) throw new Error("unavailable")
    owner = event.sender
    receiver ??= createFigmaReceiver({
      onReceived: (payload) => tell(FIGMA_IMPORT_CHANNELS.received, payload),
      onClosed: (reason) => tell(FIGMA_IMPORT_CHANNELS.closed, reason),
    })
    return receiver.start()
  })
  ipcMain.handle(FIGMA_IMPORT_CHANNELS.revealPlugin, (event) => {
    if (!isAppPage(event)) throw new Error("unavailable")
    const manifest = join(figmaPluginDir(), "manifest.json")
    if (!existsSync(manifest)) return false
    shell.showItemInFolder(manifest)
    return true
  })
  ipcMain.handle(FIGMA_IMPORT_CHANNELS.stop, (event) => {
    if (!isAppPage(event)) throw new Error("unavailable")
    receiver?.stop("stopped")
  })
}

export function stopFigmaImportReceiver(): void { receiver?.stop("stopped") }
