/**
 * `window.goraFiles` for the browser: «Файлы» upload tray, picking, downloads (the desktop's is src/main/windows/files-ipc.ts +
 * src/main/server-connection/split/files-transfers.ts).
 *
 * The same renderer code runs on both: it hands paths to `inspect` / `enqueue`, shows `transfers()` in the tray and calls
 * `download`. In the page a «path» is the registry's fake path of a File (./registry.ts) and the bytes go from the File
 * through the resumable `/uploads` API (./uploader.ts), then `fileManager.importUpload` publishes them into the folder.
 * Three items run at once; the files of one folder four at a time. The queue lives in the page (a File cannot outlive a
 * reload): after a reload the server still holds the half-sent bytes, so picking the same file again continues where it
 * stopped. What only exists on a Mac (open in a Mac app, reveal in Finder, drag to Finder, Finder clipboard) answers «not here».
 */
import type { GoraFileRef, GoraFilesApi, GoraTransferRow, GoraTransferSnapshot, GoraUploadConflict } from "../../preload/files"
import { FILE_UPLOAD_KIND, FILE_UPLOAD_OWNER } from "./constants"
import { translate } from "../../renderer/lib/i18n"
import { FileRegistry, type FileTree, type FolderFile } from "./registry"
import { uploadFile, UploadError, type UploadDeps } from "./uploader"
import { webFetch } from "../fetch"
import type { TicketClient } from "../tickets"

type CallFn = (type: "query" | "mutation", path: string, input?: unknown) => Promise<unknown>

export interface WebFilesOptions {
  registry: FileRegistry
  call: CallFn
  tickets: Pick<TicketClient, "readTicket" | "withTicket">
  fetch?: UploadDeps["fetch"]
  win?: Window & typeof globalThis
  chunkBytes?: number
  /** Parallel upload items (default 3). */
  concurrency?: number
  /** Parallel files inside one folder (default 4). */
  folderConcurrency?: number
}

type Request = { localPath: string; dir: string; onConflict?: GoraUploadConflict; as?: string }

interface Item {
  id: string
  request: Request
  row: GoraTransferRow
  abort: AbortController | null
  /** Bytes of the files already finished (the current ones add to `received` as they go). */
  progress: Map<File, number>
}

const MAX_SNAPSHOT_ROWS = 200
const ACTIVE = new Set<GoraTransferRow["state"]>(["preparing", "uploading", "publishing"])
const FINISHED = new Set<GoraTransferRow["state"]>(["done", "failed", "cancelled", "skipped"])

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const codeOf = (error: unknown): string => String((error as { code?: unknown; data?: { code?: unknown } } | null)?.data?.code ?? (error as { code?: unknown } | null)?.code ?? "")
const isAbort = (error: unknown): boolean => (error as { name?: string } | null)?.name === "AbortError"

async function pool<T>(items: readonly T[], width: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  let failure: unknown = null
  const worker = async () => {
    while (failure === null) {
      const index = next
      next += 1
      if (index >= items.length) return
      try {
        await run(items[index]!)
      } catch (error) {
        failure = error
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker))
  if (failure !== null) throw failure
}

export function createWebFilesApi(options: WebFilesOptions): GoraFilesApi {
  const { registry, call } = options
  const win = (): Window & typeof globalThis => options.win ?? window
  const doFetch = options.fetch ?? ((path: string, init?: RequestInit) => webFetch(path, init))
  const uploadDeps: UploadDeps = { fetch: doFetch, ...(options.chunkBytes ? { chunkBytes: options.chunkBytes } : {}) }
  const concurrency = options.concurrency ?? 3
  const folderConcurrency = options.folderConcurrency ?? 4

  const items: Item[] = []
  const listeners = new Set<(snapshot: GoraTransferSnapshot) => void>()
  let completed = 0
  let counter = 0
  let running = 0
  let emitTimer: ReturnType<typeof setTimeout> | null = null

  const snapshot = (): GoraTransferSnapshot => {
    const rows = items.map((item) => item.row)
    const totals = { items: rows.length, finished: 0, failed: 0, active: 0, size: 0, received: 0 }
    for (const row of rows) {
      totals.size += row.size
      totals.received += row.received
      if (FINISHED.has(row.state)) totals.finished += 1
      if (row.state === "failed") totals.failed += 1
      if (ACTIVE.has(row.state)) totals.active += 1
    }
    return { rows: rows.slice(-MAX_SNAPSHOT_ROWS), totals, completed }
  }
  const emit = (immediately = false) => {
    const send = () => {
      emitTimer = null
      const current = snapshot()
      for (const listener of [...listeners]) listener(current)
    }
    if (immediately) {
      if (emitTimer) clearTimeout(emitTimer)
      send()
    } else if (!emitTimer) emitTimer = setTimeout(send, 120)
  }

  const treeOf = async (path: string): Promise<{ kind: "file"; file: File } | { kind: "dir"; tree: FileTree } | null> => {
    const entry = registry.get(path)
    if (!entry) return null
    if (entry.kind === "file") return { kind: "file", file: entry.file }
    return { kind: "dir", tree: await entry.load() }
  }

  // ── The server steps (the same procedures the Mac queue calls) ─────────────────────────────────────────────
  const exists = async (path: string): Promise<boolean> => {
    try {
      await call("query", "fileManager.stat", { path })
      return true
    } catch (error) {
      if (/NOT_FOUND|не найден/i.test(codeOf(error) + messageOf(error))) return false
      throw error
    }
  }

  const createEmpty = async (input: { dir: string; name: string; relativeDir?: string; onConflict?: GoraUploadConflict }): Promise<void> => {
    let dir = input.dir
    if (input.relativeDir) dir = ((await call("mutation", "fileManager.mkdirp", { parent: input.dir, path: input.relativeDir })) as { path: string }).path
    if (input.onConflict === "skip" || input.onConflict === "replace") {
      const target = `${dir}/${input.name}`
      if (await exists(target)) {
        if (input.onConflict === "skip") return
        await call("mutation", "fileManager.trash", { paths: [target] })
      }
    }
    await call("mutation", "fileManager.createFile", { dir, name: input.name, text: "" })
  }

  const uploadOne = async (
    item: Item,
    entry: FolderFile,
    dir: string,
    relativeDir: string | undefined,
    onConflict: GoraUploadConflict | undefined,
    signal: AbortSignal,
  ): Promise<{ skipped: boolean; name: string; path?: string }> => {
    const { file } = entry
    if (file.size === 0) {
      await createEmpty({ dir, name: entry.name, ...(relativeDir ? { relativeDir } : {}), ...(onConflict ? { onConflict } : {}) })
      return { skipped: false, name: entry.name }
    }
    const asset = await uploadFile(
      file,
      { kind: FILE_UPLOAD_KIND, ownerType: FILE_UPLOAD_OWNER, ownerId: "drive", name: entry.name },
      uploadDeps,
      {
        signal,
        onPrepare: () => {
          if (item.row.state === "queued" || item.row.state === "preparing") item.row.state = "preparing"
          emit()
        },
        onProgress: (received) => {
          item.progress.set(file, received)
          item.row.state = "uploading"
          item.row.received = [...item.progress.values()].reduce((sum, value) => sum + value, 0)
          emit()
        },
      },
    )
    item.progress.set(file, file.size)
    item.row.received = [...item.progress.values()].reduce((sum, value) => sum + value, 0)
    item.row.state = "publishing"
    emit()
    const imported = (await call("mutation", "fileManager.importUpload", {
      uploadId: asset.id,
      dir,
      name: entry.name,
      ...(relativeDir ? { relativeDir } : {}),
      ...(onConflict ? { onConflict } : {}),
    })) as { name: string; path?: string; skipped?: boolean }
    return { skipped: imported.skipped === true, name: imported.name, ...(imported.path ? { path: imported.path } : {}) }
  }

  const runItem = async (item: Item): Promise<void> => {
    const abort = new AbortController()
    item.abort = abort
    item.row.state = "preparing"
    item.row.error = null
    emit(true)
    try {
      const resolved = await treeOf(item.request.localPath)
      if (!resolved) throw new Error(translate("srvConnection.upload.changed", { name: item.row.name }))
      const { dir, onConflict } = item.request
      if (resolved.kind === "file") {
        item.row.size = resolved.file.size
        item.progress.clear()
        const result = await uploadOne(item, { file: resolved.file, name: item.request.as ?? resolved.file.name, relativeDir: "" }, dir, undefined, onConflict, abort.signal)
        item.row.state = result.skipped ? "skipped" : "done"
        item.row.filesDone = result.skipped ? 0 : 1
        item.row.savedAs = result.name !== item.row.name ? result.name : null
      } else {
        const top = item.request.as ?? item.row.name
        const files = resolved.tree.files
        item.row.folder = true
        item.row.files = files.length
        item.row.size = files.reduce((sum, entry) => sum + entry.file.size, 0)
        item.progress.clear()
        for (const emptyDir of resolved.tree.emptyDirs) {
          const relative = item.request.as ? emptyDir.replace(/^[^/]+/, top) : emptyDir
          await call("mutation", "fileManager.mkdirp", { parent: dir, path: relative })
        }
        await pool(files, folderConcurrency, async (entry) => {
          if (abort.signal.aborted) throw new DOMException("aborted", "AbortError")
          const relativeDir = item.request.as ? entry.relativeDir.replace(/^[^/]+/, top) : entry.relativeDir
          try {
            const result = await uploadOne(item, entry, dir, relativeDir, onConflict, abort.signal)
            if (!result.skipped) item.row.filesDone += 1
          } catch (error) {
            if (isAbort(error)) throw error
            item.row.filesFailed += 1
            item.row.error = messageOf(error)
          }
          emit()
        })
        item.row.state = item.row.filesFailed ? "failed" : "done"
      }
      if (item.row.state === "done") {
        completed += 1
        registry.release(item.request.localPath)
      }
    } catch (error) {
      if (isAbort(error) || abort.signal.aborted) item.row.state = "cancelled"
      else {
        item.row.state = "failed"
        item.row.error = error instanceof UploadError || error instanceof Error ? error.message : String(error)
      }
    } finally {
      item.abort = null
      emit(true)
    }
  }

  const pump = () => {
    while (running < concurrency) {
      const next = items.find((item) => item.row.state === "queued")
      if (!next) return
      running += 1
      next.row.state = "preparing"
      void runItem(next).finally(() => {
        running -= 1
        pump()
      })
    }
  }

  const nameOf = (path: string): string => registry.get(path)?.name ?? path.split("/").pop() ?? path

  return {
    status: async () => ({ connected: true, mode: "server" as const, dragLimitBytes: 0 }),
    transfers: async () => snapshot(),
    onTransfers(callback) {
      listeners.add(callback)
      return () => {
        listeners.delete(callback)
      }
    },

    async inspect(localPaths) {
      return Promise.all(
        localPaths.map(async (localPath) => {
          const entry = registry.get(localPath)
          const name = nameOf(localPath)
          if (!entry) return { localPath, name, kind: "file" as const, size: 0, files: 0, error: translate("srvConnection.upload.changed", { name }) }
          if (entry.kind === "file") return { localPath, name, kind: "file" as const, size: entry.file.size, files: 1, error: null }
          try {
            const tree = await entry.load()
            return { localPath, name, kind: "dir" as const, size: tree.files.reduce((sum, file) => sum + file.file.size, 0), files: tree.files.length, error: null }
          } catch (error) {
            return { localPath, name, kind: "dir" as const, size: 0, files: 0, error: messageOf(error) }
          }
        }),
      )
    },

    pick: (pickOptions) =>
      new Promise<string[]>((resolve) => {
        const doc = win().document
        const input = doc.createElement("input")
        input.type = "file"
        input.style.display = "none"
        if (pickOptions.folders) input.setAttribute("webkitdirectory", "")
        else input.multiple = true
        let settled = false
        const finish = (paths: string[]) => {
          if (settled) return
          settled = true
          input.remove()
          resolve(paths)
        }
        input.addEventListener("change", () => {
          const files = Array.from(input.files ?? [])
          if (pickOptions.folders) {
            const folder = registry.addPickedFolder(files)
            finish(folder ? [folder] : [])
          } else finish(files.map((file) => registry.addFile(file)))
        })
        input.addEventListener("cancel", () => finish([]))
        doc.body.appendChild(input)
        input.click()
      }),

    async enqueue(requests) {
      const added: Item[] = []
      let files = 0
      for (const request of requests) {
        const entry = registry.get(request.localPath)
        if (!entry) continue
        counter += 1
        const name = request.as ?? entry.name
        const row: GoraTransferRow = {
          id: `w${Date.now().toString(36)}-${counter}`,
          kind: "upload",
          name,
          dir: request.dir,
          folder: entry.kind === "dir",
          files: entry.kind === "file" ? 1 : 0,
          filesDone: 0,
          filesFailed: 0,
          size: entry.kind === "file" ? entry.file.size : 0,
          received: 0,
          state: "queued",
          error: null,
          savedAs: null,
          localPath: null,
        }
        if (entry.kind === "file") files += 1
        added.push({ id: row.id, request, row, abort: null, progress: new Map() })
      }
      items.push(...added)
      // A folder's file count is known once it is walked; report what the queue holds now.
      for (const item of added) {
        const entry = registry.get(item.request.localPath)
        if (entry?.kind === "dir") {
          void entry.load().then((tree) => {
            if (item.row.state === "queued" || item.row.state === "preparing") {
              item.row.files = tree.files.length
              item.row.size = tree.files.reduce((sum, file) => sum + file.file.size, 0)
              emit()
            }
          }, () => {})
        }
      }
      emit(true)
      pump()
      return { rows: added.map((item) => item.id), files }
    },

    async cancel(ids) {
      let cancelled = 0
      for (const item of items) {
        if (ids !== "all" && !ids.includes(item.id)) continue
        if (item.row.state === "queued") {
          item.row.state = "cancelled"
          cancelled += 1
        } else if (item.abort && ACTIVE.has(item.row.state)) {
          item.abort.abort()
          cancelled += 1
        }
      }
      emit(true)
      return { cancelled }
    },

    async retry(ids) {
      let retried = 0
      for (const item of items) {
        if (!ids.includes(item.id) || (item.row.state !== "failed" && item.row.state !== "cancelled")) continue
        if (!registry.get(item.request.localPath)) continue
        item.row.state = "queued"
        item.row.error = null
        item.row.filesFailed = 0
        item.row.filesDone = 0
        item.row.received = 0
        item.progress.clear()
        retried += 1
      }
      emit(true)
      pump()
      return { retried }
    },

    async clear() {
      for (let i = items.length - 1; i >= 0; i -= 1) if (FINISHED.has(items[i]!.row.state)) items.splice(i, 1)
      emit(true)
      return { ok: true as const }
    },

    async download({ entries, zipName }: { entries: GoraFileRef[]; saveAs: boolean; zipName?: string }) {
      const ticket = await options.tickets.readTicket()
      const single = entries.length === 1 && entries[0]!.kind === "file"
      let path: string
      let filename: string
      if (single) {
        path = `/files/raw?${new URLSearchParams({ path: entries[0]!.path, download: "1" }).toString()}`
        filename = entries[0]!.name
      } else {
        const query = new URLSearchParams()
        for (const entry of entries) query.append("path", entry.path)
        const name = zipName ?? (entries.length === 1 ? `${entries[0]!.name}.zip` : translate("files.workspace.archiveName") + ".zip")
        query.set("name", name)
        path = `/files/zip?${query.toString()}`
        filename = name
      }
      const anchor = win().document.createElement("a")
      anchor.href = options.tickets.withTicket(path, ticket)
      anchor.download = filename
      anchor.rel = "noopener"
      win().document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      counter += 1
      return { started: true as const, id: `d${counter}`, destination: translate("files.workspace.webDownloadTo") }
    },

    revealDownload: async () => ({ revealed: false }),
    open: async () => ({ opened: false, copy: false }),
    onWriteback: () => () => {},
    revealInDrive: async () => ({ revealed: false }),
    prepareDrag: async () => ({ ready: [] }),
    startDrag: () => {},
    dragCacheRoot: async () => "",
    clipboardPaths: async () => [],
  }
}
