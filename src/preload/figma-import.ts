import type { IpcRenderer } from "electron"
import type { FigmaReceived, FigmaReceiverClosed, GoraFigmaImportApi } from "../shared/figma-import"

/** The Gora Export receiver as `window.goraFigmaImport` (src/main/windows/figma-import-ipc.ts). Raw channel names stay here. */
export function createFigmaImportPreloadApi(ipc: Pick<IpcRenderer, "invoke" | "on" | "removeListener">): GoraFigmaImportApi {
  return {
    start: () => ipc.invoke("figma-import:start"),
    stop: () => ipc.invoke("figma-import:stop"),
    revealPlugin: () => ipc.invoke("figma-import:reveal-plugin"),
    onReceived: (callback) => {
      const listener = (_event: unknown, payload: FigmaReceived) => callback(payload)
      ipc.on("figma-import:received", listener)
      return () => ipc.removeListener("figma-import:received", listener)
    },
    onClosed: (callback) => {
      const listener = (_event: unknown, reason: FigmaReceiverClosed) => callback(reason)
      ipc.on("figma-import:closed", listener)
      return () => ipc.removeListener("figma-import:closed", listener)
    },
  }
}
