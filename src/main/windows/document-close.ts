import { ipcMain, type BrowserWindow } from "electron"
import { DocumentCloseHandshake } from "../lib/document-close-handshake"
import { DOCUMENT_CLOSE_ACK } from "../../shared/document-close"

const handshake = new DocumentCloseHandshake()
let registered = false
export function prepareDocumentWindows(windows: BrowserWindow[]) {
  if (!registered) {
    registered = true
    ipcMain.on(DOCUMENT_CLOSE_ACK, (event, result: unknown) => {
      if (!result || typeof result !== "object") return
      const ack = result as Record<string, unknown>
      if (typeof ack.requestId !== "string" || typeof ack.ready !== "boolean") return
      if (event.senderFrame !== event.sender.mainFrame) return
      handshake.acknowledge(event.sender.id, { requestId: ack.requestId, ready: ack.ready,
        error: typeof ack.error === "string" ? ack.error : undefined })
    })
  }
  return handshake.prepare(windows.filter(w => !w.isDestroyed()).map(window => ({
    id: window.webContents.id,
    send: (channel, id) => window.webContents.send(channel, id),
  })))
}
