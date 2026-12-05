import type { IpcRenderer } from "electron"

/** One row of the transfer tray (a file, or a whole uploaded folder). */
export interface GoraTransferRow {
  id: string
  kind: "upload" | "download"
  name: string
  dir: string | null
  folder: boolean
  files: number
  filesDone: number
  filesFailed: number
  size: number
  received: number
  state: "queued" | "preparing" | "uploading" | "publishing" | "done" | "failed" | "cancelled" | "skipped"
  error: string | null
  savedAs: string | null
  localPath: string | null
}

export interface GoraTransferSnapshot {
  rows: GoraTransferRow[]
  totals: { items: number; finished: number; failed: number; active: number; size: number; received: number }
  completed: number
}

/** `readOnly`: read-only entries and links are opened as copies that are not saved back. */
export interface GoraFileRef { path: string; name: string; kind: "dir" | "file"; size: number; mtimeMs: number; readOnly?: boolean }

/** A save in a copy opened with «Открыть в приложении» (`files:writeback`). */
export interface GoraWritebackEvent {
  /** The server file the save went to (the one opened, or the Mac's copy after a conflict). */
  path: string
  name: string
  state: "saving" | "saved" | "conflict" | "failed"
  /** conflict: the file changed on the server; the Mac's edits were saved under this name in the same folder. */
  copyName?: string
  /** failed: why (after retries). */
  error?: string
  /** A native notification already told the owner (conflict, failed): skip the toast. */
  notified?: boolean
}
export type GoraUploadConflict = "keepBoth" | "replace" | "skip"

/** «Файлы» on the Mac (src/main/windows/files-ipc.ts). */
export interface GoraFilesApi {
  status(): Promise<{ connected: boolean; mode: "server" | "local" | "offline"; dragLimitBytes: number }>
  transfers(): Promise<GoraTransferSnapshot>
  onTransfers(callback: (snapshot: GoraTransferSnapshot) => void): () => void
  /** What dropped or picked Mac paths are (folders: size and file count). */
  inspect(localPaths: string[]): Promise<Array<{ localPath: string; name: string; kind: "file" | "dir"; size: number; files: number; error: string | null }>>
  pick(options: { folders: boolean }): Promise<string[]>
  enqueue(requests: Array<{ localPath: string; dir: string; onConflict?: GoraUploadConflict; as?: string }>): Promise<{ rows: string[]; files: number }>
  cancel(ids: string[] | "all"): Promise<{ cancelled: number }>
  retry(ids: string[]): Promise<{ retried: number }>
  clear(): Promise<{ ok: true }>
  download(input: { entries: GoraFileRef[]; saveAs: boolean; zipName?: string }): Promise<{ started: false } | { started: true; id: string; destination: string }>
  revealDownload(id: string): Promise<{ revealed: boolean }>
  /**
   * `syncing`: a copy whose saves go back to the server (see onWriteback).
   * `reason`: why a writable file's copy is not synced (Russian, for the owner).
   */
  open(entry: GoraFileRef): Promise<{ opened: boolean; copy: boolean; syncing?: boolean; reason?: string }>
  onWriteback(callback: (event: GoraWritebackEvent) => void): () => void
  revealInDrive(path: string): Promise<{ revealed: boolean }>
  prepareDrag(entries: GoraFileRef[]): Promise<{ ready: Array<{ path: string; localPath: string }> }>
  /** Call from `dragstart` (after preventDefault) with paths from prepareDrag. */
  startDrag(localPaths: string[]): void
  dragCacheRoot(): Promise<string>
  /** Files copied in Finder. */
  clipboardPaths(): Promise<string[]>
}

export function createFilesPreloadApi(ipc: Pick<IpcRenderer, "invoke" | "send" | "on" | "removeListener">): GoraFilesApi {
  return {
    status: () => ipc.invoke("files:status", {}),
    transfers: () => ipc.invoke("files:transfers", {}),
    onTransfers: (callback) => {
      const handler = (_event: unknown, snapshot: GoraTransferSnapshot) => callback(snapshot)
      ipc.on("files:transfers-changed", handler)
      return () => { ipc.removeListener("files:transfers-changed", handler) }
    },
    inspect: (localPaths) => ipc.invoke("files:inspect", { localPaths }),
    pick: (options) => ipc.invoke("files:pick", options),
    enqueue: (requests) => ipc.invoke("files:enqueue", { requests }),
    cancel: (ids) => ipc.invoke("files:cancel", { ids }),
    retry: (ids) => ipc.invoke("files:retry", { ids }),
    clear: () => ipc.invoke("files:clear", {}),
    download: (input) => ipc.invoke("files:download", input),
    revealDownload: (id) => ipc.invoke("files:reveal-download", { id }),
    open: (entry) => ipc.invoke("files:open", { entry }),
    onWriteback: (callback) => {
      const handler = (_event: unknown, event: GoraWritebackEvent) => callback(event)
      ipc.on("files:writeback", handler)
      return () => { ipc.removeListener("files:writeback", handler) }
    },
    revealInDrive: (path) => ipc.invoke("files:reveal-drive", { path }),
    prepareDrag: (entries) => ipc.invoke("files:drag-prepare", { entries }),
    startDrag: (localPaths) => ipc.send("files:drag-start", { localPaths }),
    dragCacheRoot: () => ipc.invoke("files:drag-cache", {}),
    clipboardPaths: () => ipc.invoke("files:clipboard-paths", {}),
  }
}

declare global {
  interface Window {
    /** Present in the desktop app; absent in tests and plain browsers. */
    goraFiles?: GoraFilesApi
  }
}
