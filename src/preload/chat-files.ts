import type { IpcRenderer } from "electron"

export type GoraChatFileOpenResult =
  | { opened: true; path: string }
  | { opened: false; reason: "runnable" | "no_app"; path: string }

/** Files an agent sent into a chat, on the Mac (src/main/windows/chat-files-ipc.ts). */
export interface GoraChatFilesApi {
  open(input: { assetId: string; name: string; size?: number }): Promise<GoraChatFileOpenResult>
  saveAs(input: { assetId: string; name: string }): Promise<{ saved: false } | { saved: true; path: string }>
  /** Only a path the app itself saved or opened. */
  reveal(path: string): Promise<{ revealed: boolean }>
}

export function createChatFilesPreloadApi(ipc: Pick<IpcRenderer, "invoke">): GoraChatFilesApi {
  return {
    open: (input) => ipc.invoke("chat-files:open", input),
    saveAs: (input) => ipc.invoke("chat-files:save-as", input),
    reveal: (path) => ipc.invoke("chat-files:reveal", { path }),
  }
}

declare global {
  interface Window {
    /** Present in the desktop app; absent in tests and plain browsers. */
    goraChatFiles?: GoraChatFilesApi
  }
}
