/**
 * IPC of «Файлы» on the Mac (the `goraFiles` preload bridge,
 * src/preload/files.ts): the persistent upload queue, downloads with Save As
 * and zips, «Открыть в приложении», «Показать в ~/Gora», drag-out to Finder
 * (`webContents.startDrag`) and files copied in Finder. The work itself is in
 * src/main/server-connection/split/files-transfers.ts (and files-writeback.ts:
 * saves in a copy opened on the Mac go back to the server); this file is the
 * Electron glue: windows, dialogs, clipboard, icons.
 *
 * Only the app's own pages may call these channels (same check as auth:*).
 * Every Mac path the window hands back (reveal, drag) must be one this
 * process produced: a download it finished or a copy in its drag cache.
 */
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, Notification, shell, type IpcMainEvent, type IpcMainInvokeEvent, type NativeImage } from "electron"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { z } from "zod"
import { getRuntime } from "../runtime"
import { createSplitDeps, getServerConnection } from "../server-connection"
import {
  copyLooksEdited, createTransferQueue, ensureCachedCopy, freeLocalName, inspectLocal, isInside, isRunnableName, localFilesTransport, macFileName, mountedDrivePath, openCopyPathFor,
  parseFilenamesPlist, pruneCache, remoteVersion, serverFilesTransport, zipNameFor, type FilesTransport, type LocalDrive, type TransferQueue,
} from "../server-connection/split/files-transfers"
import { createWriteback, fileStore, type Writeback, type WritebackEvent } from "../server-connection/split/files-writeback"
import { getFileManager } from "../lib/trpc/routers/runtime-services"
import { tm } from "../lib/i18n"

export const FILES_TRANSFERS_CHANGED = "files:transfers-changed"
/** A save in a copy opened on the Mac reached the server (or did not): `WritebackEvent`. */
export const FILES_WRITEBACK = "files:writeback"

const serverPath = z.string().min(1).max(4096)
const localPath = z.string().min(1).max(4096).refine((p) => p.startsWith("/"), () => ({ message: tm("srvConnection.filesIpc.needFullPath") }))
const entry = z.object({ path: serverPath, name: z.string().min(1).max(1024), kind: z.enum(["dir", "file"]), size: z.number().min(0).max(Number.MAX_SAFE_INTEGER).default(0), mtimeMs: z.number().default(0), readOnly: z.boolean().optional() })
const conflict = z.enum(["keepBoth", "replace", "skip"])
const DRAG_MAX_BYTES = 512 * 1024 * 1024
const CACHE_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000

let registered = false
let queue: TransferQueue | null = null
let writeback: Writeback | null = null
const dragIcons = new Map<string, NativeImage>()

function isAppPage(event: IpcMainInvokeEvent | IpcMainEvent): boolean {
  try {
    const url = new URL(event.sender.getURL())
    if (url.protocol === "file:") return true
    return url.hostname === "localhost" || url.hostname === "127.0.0.1"
  } catch { return false }
}

const userData = () => getRuntime().host.paths.userData
const dragCache = () => join(userData(), "cache", "files-drag")
const openCache = () => join(userData(), "cache", "files-open")

/** The server (or the local drive) the queue talks to right now; null while not connected. */
function currentTransport(): FilesTransport | null {
  try {
    const connection = getServerConnection()
    const target = connection.getActiveTarget()
    if (target.kind === "server") {
      const client = connection.getClient()
      if (!client || client.getState() !== "connected") return null
      return serverFilesTransport(createSplitDeps(connection), `server:${target.serverId}`)
    }
  } catch { /* not started */ }
  try {
    getFileManager()
    return localFilesTransport(() => getFileManager() as unknown as LocalDrive)
  } catch { return null }
}

/** The server (or local drive) files belong to right now, connected or not: copies are kept per server. */
function currentTargetKey(): string | null {
  try {
    const target = getServerConnection().getActiveTarget()
    if (target.kind === "server") return `server:${target.serverId}`
  } catch { /* not started */ }
  try { getFileManager(); return "local" } catch { return null }
}

function broadcast(channel: string, payload: unknown) {
  for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send(channel, payload)
}

export function getFilesTransferQueue(): TransferQueue {
  if (!queue) {
    queue = createTransferQueue({
      transport: currentTransport,
      storePath: join(userData(), "data", "files-transfers.json"),
      onChange: (snapshot) => broadcast(FILES_TRANSFERS_CHANGED, snapshot),
      log: (message) => console.log(message),
    })
    void queue.load()
    void pruneCache(dragCache(), CACHE_MAX_AGE_MS)
    app.once("before-quit", () => { void queue?.flush() })
  }
  return queue
}

/** Saves in «Открыть в приложении» copies go back to the server; the list survives a restart. */
function getWriteback(): Writeback {
  if (!writeback) {
    const sync = createWriteback({
      transport: currentTransport,
      onEvent: (event) => broadcast(FILES_WRITEBACK, notify(event)),
      log: (message) => console.log(message),
      store: fileStore(join(userData(), "data", "files-writeback.json")),
    })
    writeback = sync
    // Old copies go only once the list is back: a watched copy (maybe with unsaved edits) never does.
    void sync.load().then(() => pruneCache(openCache(), CACHE_MAX_AGE_MS, Date.now(), sync.watchedDirs())).catch(() => {})
  }
  return writeback
}

/** Conflicts and failures also reach the owner when «Файлы» is not on screen (`notified`: the window skips its toast). */
function notify(event: WritebackEvent): WritebackEvent {
  if (event.state !== "conflict" && event.state !== "failed") return event
  try {
    if (!Notification.isSupported()) return event
    const title = event.state === "conflict" ? tm("srvConnection.filesIpc.conflictTitle", { name: event.name }) : tm("srvConnection.filesIpc.failedTitle", { name: event.name })
    const body = event.state === "conflict" ? (event.copyName ? tm("srvConnection.filesIpc.conflictBody", { copy: event.copyName }) : "") : event.error ?? ""
    new Notification({ title, body }).show()
    return { ...event, notified: true }
  } catch { return event }
}

/**
 * Quit (a step of the before-quit handshake in src/main/index.ts, while the
 * server connection is still up): saves still waiting or uploading get up to
 * `timeoutMs`; what is left stays kept and goes out on the next launch.
 */
export async function flushFilesWriteback(timeoutMs = 8000): Promise<void> {
  if (!writeback) return
  await writeback.flush(timeoutMs)
  writeback.dispose()
}

function windowOf(event: IpcMainInvokeEvent): BrowserWindow | undefined {
  const window = BrowserWindow.fromWebContents(event.sender)
  return window && !window.isDestroyed() ? window : undefined
}

/** A plain grey square: startDrag needs an image before the real file icon is known. */
function fallbackDragIcon(): NativeImage {
  const size = 32, pixels = Buffer.alloc(size * size * 4)
  for (let i = 0; i < pixels.length; i += 4) { pixels[i] = 150; pixels[i + 1] = 150; pixels[i + 2] = 150; pixels[i + 3] = 200 }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size })
}

function handle<T extends z.ZodTypeAny, R>(channel: string, schema: T, run: (input: z.infer<T>, event: IpcMainInvokeEvent) => Promise<R> | R) {
  ipcMain.handle(channel, async (event, raw: unknown) => {
    if (!isAppPage(event)) throw new Error(tm("srvConnection.filesIpc.unavailable"))
    const parsed = schema.safeParse(raw ?? {})
    if (!parsed.success) throw new Error(tm("srvConnection.filesIpc.badRequest"))
    return run(parsed.data, event)
  })
}

export function registerFilesIPC(): void {
  if (registered) return
  registered = true

  // Copies edited while Gora was closed (or whose save had not gone out) are sent once connected.
  try { getWriteback() } catch (error) { console.warn(`[files] write-back not restored: ${error instanceof Error ? error.message : String(error)}`) }

  handle("files:status", z.object({}).passthrough(), () => {
    const transport = currentTransport()
    return { connected: Boolean(transport), mode: transport ? (transport.key === "local" ? "local" : "server") : "offline", dragLimitBytes: DRAG_MAX_BYTES }
  })

  // The tray: starting the queue here means a restored queue waits until the window shows it.
  handle("files:transfers", z.object({}).passthrough(), () => { const q = getFilesTransferQueue(); q.start(); return q.snapshot() })

  handle("files:inspect", z.object({ localPaths: z.array(localPath).min(1).max(1000) }), async ({ localPaths }) => {
    const out = []
    for (const path of localPaths) {
      try { out.push({ ...(await inspectLocal(path)), error: null }) } catch (error) {
        out.push({ localPath: path, name: path.split("/").pop() ?? path, kind: "file" as const, size: 0, files: 0, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return out
  })

  handle("files:pick", z.object({ folders: z.boolean().default(false) }), async ({ folders }, event) => {
    const window = windowOf(event)
    const options: Electron.OpenDialogOptions = {
      title: folders ? tm("srvConnection.filesIpc.pickFoldersTitle") : tm("srvConnection.filesIpc.pickFilesTitle"), buttonLabel: tm("srvConnection.filesIpc.pickButton"),
      properties: folders ? ["openDirectory", "multiSelections", "createDirectory"] : ["openFile", "multiSelections"],
    }
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
    return result.canceled ? [] : result.filePaths
  })

  handle("files:enqueue", z.object({ requests: z.array(z.object({ localPath, dir: serverPath, onConflict: conflict.optional(), as: z.string().min(1).max(255).optional() })).min(1).max(1000) }),
    ({ requests }) => getFilesTransferQueue().enqueueUploads(requests))

  handle("files:cancel", z.object({ ids: z.union([z.literal("all"), z.array(z.string().max(100)).max(10_000)]) }), ({ ids }) => ({ cancelled: getFilesTransferQueue().cancel(ids) }))
  handle("files:retry", z.object({ ids: z.array(z.string().max(100)).min(1).max(10_000) }), ({ ids }) => ({ retried: getFilesTransferQueue().retry(ids) }))
  handle("files:clear", z.object({}).passthrough(), () => { getFilesTransferQueue().clear(); return { ok: true } })

  /** «Скачать» (to ~/Downloads) and «Скачать как…» (Save As); folders and selections come as one zip. */
  handle("files:download", z.object({ entries: z.array(entry).min(1).max(1000), saveAs: z.boolean().default(false), zipName: z.string().min(1).max(255).optional() }), async ({ entries, saveAs, zipName }, event) => {
    const single = entries.length === 1 && entries[0]!.kind === "file" ? entries[0]! : null
    const name = macFileName(single ? single.name : (zipName && /\.zip$/i.test(zipName) ? zipName : zipName ? `${zipName}.zip` : zipNameFor(entries)))
    const downloads = join(homedir(), "Downloads")
    let destination: string
    if (saveAs) {
      const window = windowOf(event)
      const options: Electron.SaveDialogOptions = { title: tm("srvConnection.filesIpc.saveTitle"), buttonLabel: tm("srvConnection.filesIpc.saveButton"), defaultPath: join(downloads, name) }
      const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options)
      if (result.canceled || !result.filePath) return { started: false as const }
      destination = result.filePath
    } else {
      destination = join(downloads, await freeLocalName(downloads, name))
    }
    const { id, done } = getFilesTransferQueue().download({
      paths: entries.map((item) => item.path), zip: !single, zipName: name, destination, name, size: single?.size,
    })
    done.catch(() => { /* shown in the tray */ })
    return { started: true as const, id, destination }
  })

  handle("files:reveal-download", z.object({ id: z.string().max(100) }), ({ id }) => {
    const path = getFilesTransferQueue().downloadedPath(id)
    if (!path || !existsSync(path)) return { revealed: false }
    shell.showItemInFolder(path)
    return { revealed: true }
  })

  /**
   * «Открыть в приложении»: from the mounted «Gora» disk when it is there,
   * else a downloaded copy whose saves go back to the server (`syncing`;
   * not for read-only entries and links).
   */
  handle("files:open", z.object({ entry }), async ({ entry: item }) => {
    if (item.kind !== "file") throw new Error(tm("srvConnection.filesIpc.onlyFile"))
    if (isRunnableName(item.name)) throw new Error(tm("srvConnection.filesIpc.runnable"))
    const mounted = await mountedDrivePath(item.path)
    if (mounted) {
      const failure = await shell.openPath(mounted)
      if (!failure) return { opened: true, copy: false }
    }
    const openLocal = async (local: string) => {
      const failure = await shell.openPath(local)
      if (failure) throw new Error(tm("srvConnection.filesIpc.noApp", { name: item.name }))
    }
    const writable = !item.readOnly
    const sync = writable ? getWriteback() : null
    const key = currentTargetKey()
    if (!key) throw new Error(tm("srvConnection.filesIpc.noConnection"))
    // `reason`: why a writable file's copy is not saved back (shown by the window).
    const result = (syncing: boolean, reason?: string) => ({ opened: true, copy: true, syncing, ...(!syncing && writable && reason ? { reason } : {}) })
    const copies = sync ? await sync.copiesOf(key, item.path) : []
    // Saved on the Mac and not on the server yet: open those edits, never a download over them.
    const edited = copies.filter((copy) => copy.dirty).sort((a, b) => b.activeAt - a.activeAt)[0]
    if (sync && edited) {
      sync.reopened(edited.localPath)
      await openLocal(edited.localPath)
      return result(true)
    }
    // The server's current version: the copy is made from it and saves are based on it. Offline
    // (the server known, not connected) the listing's version is the base and saves wait for it.
    const transport = currentTransport()
    const remote = transport ? await transport.stat(item.path).catch(() => null) : null
    if (remote && remote.kind !== "file") throw new Error(tm("srvConnection.filesIpc.onlyFile"))
    const current = remote ? { ...item, size: remote.size, mtimeMs: remote.mtimeMs } : item
    const version = remoteVersion(current)
    let reason: string | undefined = remote?.readOnly || remote?.link ? tm("srvConnection.filesIpc.readOnlyCopy") : undefined
    const track = async (localPath: string, editedCopy = false) => {
      if (!sync || reason) return false
      try { await sync.track({ path: item.path, name: item.name, localPath, base: version, key, edited: editedCopy }); return true } catch (error) {
        reason = error instanceof Error ? error.message : String(error)
        return false
      }
    }
    // A copy made from this version is reused; a copy with an older one may still be open in its app:
    // the new version gets a copy of its own and the old copy keeps its base (its next save goes aside).
    const reuse = copies.find((copy) => copy.base === version)
    const local = reuse?.localPath ?? openCopyPathFor(openCache(), key, item, copies.length ? version : null)
    if (!reuse && writable && await copyLooksEdited(local)) {
      // Changed since Gora wrote it, with no record (an earlier run): opened as it is, never downloaded over.
      const syncing = await track(local, true)
      await openLocal(local)
      return result(syncing, reason)
    }
    const release = sync?.hold(local) ?? (() => {})
    let syncing = false
    try {
      // An edit saved since the look above: never downloaded over or taken as synced.
      if (sync && await sync.hasLocalChanges(local)) {
        sync.reopened(local)
        await openLocal(local)
        return result(true)
      }
      await ensureCachedCopy(getFilesTransferQueue(), openCache(), current, { localPath: local })
      syncing = await track(local)
      await openLocal(local)
    } finally { release() }
    return result(syncing, reason ?? tm("srvConnection.filesIpc.copyNotSynced"))
  })

  handle("files:reveal-drive", z.object({ path: serverPath }), async ({ path }) => {
    const mounted = await mountedDrivePath(path)
    if (!mounted) return { revealed: false }
    shell.showItemInFolder(mounted)
    return { revealed: true }
  })

  /** Copies for dragging out to Finder (files only, up to 512 MiB each); answers the ones that are ready. */
  handle("files:drag-prepare", z.object({ entries: z.array(entry).min(1).max(50) }), async ({ entries }) => {
    const q = getFilesTransferQueue()
    const ready: Array<{ path: string; localPath: string }> = []
    await Promise.all(entries.filter((item) => item.kind === "file" && item.size <= DRAG_MAX_BYTES).map(async (item) => {
      try {
        const local = await ensureCachedCopy(q, dragCache(), item, { quiet: true })
        if (!dragIcons.has(local)) {
          const icon = await app.getFileIcon(local, { size: "normal" }).catch(() => null)
          if (icon && !icon.isEmpty()) { dragIcons.set(local, icon); if (dragIcons.size > 200) dragIcons.delete(dragIcons.keys().next().value!) }
        }
        ready.push({ path: item.path, localPath: local })
      } catch { /* not ready: the internal drag still works */ }
    }))
    return { ready }
  })

  // Must answer while the mouse button is still down: a send, not an invoke.
  ipcMain.on("files:drag-start", (event, raw: unknown) => {
    if (!isAppPage(event)) return
    const parsed = z.object({ localPaths: z.array(localPath).min(1).max(50) }).safeParse(raw)
    if (!parsed.success) return
    const root = dragCache()
    const files = parsed.data.localPaths.filter((path) => isInside(root, path) && existsSync(path))
    if (!files.length) return
    event.sender.startDrag({ file: files[0]!, files, icon: dragIcons.get(files[0]!) ?? fallbackDragIcon() })
  })

  /** Files copied in Finder (⌘C) as Mac paths, for ⌘V into a folder. */
  handle("files:clipboard-paths", z.object({}).passthrough(), () => {
    if (process.platform !== "darwin") return []
    const plist = clipboard.read("NSFilenamesPboardType")
    const paths = plist ? parseFilenamesPlist(plist) : []
    if (paths.length) return paths
    const url = clipboard.read("public.file-url")
    if (url?.startsWith("file://")) { try { return [fileURLToPath(url)] } catch { return [] } }
    return []
  })

  /** The drag cache root, so the window can tell its own drags from Finder's. */
  handle("files:drag-cache", z.object({}).passthrough(), () => dragCache())
}
