/**
 * Browser files, installed before the renderer boots (src/web/main.tsx): `window.goraFiles` (the upload tray, picking,
 * downloads), `window.webUtils.getPathForFile` (a dropped or pasted File as a registry path), and the direct uploads the
 * client handlers of ./client-handlers.ts call (chat attachments, Studio audio).
 */
import { createWebFilesApi } from "./files-api"
import { createDirectUploads, type DirectUploads } from "./direct-uploads"
import { FileRegistry, treeFromDirectoryEntry, watchDrops } from "./registry"
import { tickets } from "../tickets"

type CallFn = (type: "query" | "mutation", path: string, input?: unknown) => Promise<unknown>

/** Calls the server through the web tRPC client (loaded on first use: it needs the runtime target to exist). */
const lazyCall: CallFn = async (type, path, input) => {
  const { trpcUntypedClient } = await import("../trpc")
  return type === "query" ? trpcUntypedClient.query(path, input) : trpcUntypedClient.mutation(path, input)
}

let uploads: DirectUploads | null = null

export function getDirectUploads(): DirectUploads {
  if (!uploads) throw new Error("web files are not installed")
  return uploads
}

export interface InstallWebFilesOptions {
  win?: Window & typeof globalThis
  call?: CallFn
}

export function installWebFiles(options: InstallWebFilesOptions = {}): { registry: FileRegistry; dispose: () => void } {
  const win = options.win ?? window
  const call = options.call ?? lazyCall
  const registry = new FileRegistry()
  const directories = new WeakMap<File, FileSystemDirectoryEntry>()
  const stopDrops = watchDrops(win, directories)

  const api = createWebFilesApi({ registry, call, tickets: tickets(), win })
  uploads = createDirectUploads({ registry, call })

  // `webUtils.getPathForFile` of the preload: a File becomes a registry path; a dropped folder becomes a folder entry.
  const getPathForFile = (file: File): string => {
    const directory = directories.get(file)
    if (directory) return registry.addFolder(directory.name, () => treeFromDirectoryEntry(directory))
    return registry.addFile(file)
  }
  Object.defineProperty(win, "goraFiles", { value: api, configurable: true, writable: true })
  Object.defineProperty(win, "webUtils", { value: { getPathForFile }, configurable: true, writable: true })
  return {
    registry,
    dispose: () => {
      stopDrops()
      uploads = null
    },
  }
}
