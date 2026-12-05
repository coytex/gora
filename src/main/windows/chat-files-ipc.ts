/**
 * IPC of files in chats on the Mac (the `goraChatFiles` preload bridge,
 * src/preload/chat-files.ts): «Открыть», «Сохранить как…», «Показать в Finder»
 * for `gora-asset://<id>` files. The work is in
 * src/main/lib/chat-files/desktop-files.ts; this file is the Electron glue
 * (dialog, shell, the asset protocol's session). Only the app's own pages may
 * call these channels, and the window never names a Mac path to open: it
 * names an asset id.
 */
import { BrowserWindow, dialog, ipcMain, session, shell, type IpcMainInvokeEvent } from "electron"
import { homedir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { getRuntime } from "../runtime"
import { ChatFileError, createChatFilesDesktop, type ChatFilesDesktop } from "../lib/chat-files/desktop-files"
import { freeLocalName, isRunnableName, markQuarantined } from "../server-connection/split/files-transfers"

let registered = false
let desktop: ChatFilesDesktop | null = null

function isAppPage(event: IpcMainInvokeEvent): boolean {
  try {
    const url = new URL(event.sender.getURL())
    if (url.protocol === "file:") return true
    return url.hostname === "localhost" || url.hostname === "127.0.0.1"
  } catch { return false }
}

function getDesktop(): ChatFilesDesktop {
  if (!desktop) {
    desktop = createChatFilesDesktop({
      cacheDir: join(getRuntime().host.paths.userData, "cache", "chat-files"),
      downloadsDir: join(homedir(), "Downloads"),
      // The asset protocol is installed on the default session (src/main/index.ts).
      fetchAsset: (assetId, signal) => session.defaultSession.fetch(`gora-asset://${assetId}`, { signal }),
      openPath: (path) => shell.openPath(path),
      showItemInFolder: (path) => shell.showItemInFolder(path),
      showSaveDialog: async (options) => {
        const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
        const result = window && !window.isDestroyed() ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options)
        return result.canceled || !result.filePath ? null : result.filePath
      },
      isRunnableName,
      markQuarantined,
      freeName: freeLocalName,
    })
  }
  return desktop
}

const assetInput = z.object({ assetId: z.string().min(1).max(64), name: z.string().max(1024), size: z.number().min(0).optional() })

function handle<T extends z.ZodTypeAny, R>(channel: string, schema: T, run: (input: z.infer<T>) => Promise<R> | R) {
  ipcMain.handle(channel, async (event, raw: unknown) => {
    if (!isAppPage(event)) throw new Error("unavailable")
    const parsed = schema.safeParse(raw ?? {})
    if (!parsed.success) throw new Error("bad_request")
    try {
      return await run(parsed.data)
    } catch (error) {
      // The window maps the code to its own message.
      throw new Error(error instanceof ChatFileError ? error.code : error instanceof Error ? error.message : String(error))
    }
  })
}

export function registerChatFilesIPC(): void {
  if (registered) return
  registered = true
  handle("chat-files:open", assetInput, (input) => getDesktop().open(input))
  handle("chat-files:save-as", assetInput.omit({ size: true }), (input) => getDesktop().saveAs(input))
  handle("chat-files:reveal", z.object({ path: z.string().min(1).max(4096) }), ({ path }) => ({ revealed: getDesktop().reveal(path) }))
}
