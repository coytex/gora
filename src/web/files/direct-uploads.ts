/**
 * Uploads that are not the tray's: a chat attachment (`fileManager.upload`, one dropped file into the library) and a
 * recording for Studio (`studio.uploadAudioInput`). On the Mac these are procedures of the desktop half that read a Mac path;
 * in the page the «path» is the registry's fake path of a File (./registry.ts) and the same resumable API carries the bytes.
 */
import { translate } from "../../renderer/lib/i18n"
import { webFetch } from "../fetch"
import { FILE_UPLOAD_KIND, FILE_UPLOAD_OWNER, STUDIO_AUDIO_INPUT_KIND, STUDIO_OWNER } from "./constants"
import type { FileRegistry } from "./registry"
import { uploadFile, type UploadDeps } from "./uploader"

export interface UploadProgress {
  received: number
  size: number
  state: "uploading" | "publishing" | "done" | "failed"
  error?: string
}

/** The most one transcript upload takes (src/main/server-connection/split/studio.ts). */
export const STUDIO_AUDIO_UPLOAD_BYTES_MAX = 200 * 1024 * 1024

type CallFn = (type: "query" | "mutation", path: string, input?: unknown) => Promise<unknown>

export interface DirectUploads {
  upload(input: { dir: string; localPath: string; key: string }): Promise<unknown>
  progress(keys: string[]): Record<string, UploadProgress>
  uploadStudioAudio(input: { localPath: string }, signal?: AbortSignal): Promise<{ assetId: string }>
}

export function createDirectUploads(options: { registry: FileRegistry; call: CallFn; fetch?: UploadDeps["fetch"]; chunkBytes?: number }): DirectUploads {
  const { registry, call } = options
  const deps: UploadDeps = { fetch: options.fetch ?? ((path, init) => webFetch(path, init)), ...(options.chunkBytes ? { chunkBytes: options.chunkBytes } : {}) }
  const progress = new Map<string, UploadProgress>()
  const track = (key: string, value: UploadProgress) => {
    progress.delete(key)
    progress.set(key, value)
    while (progress.size > 500) progress.delete(progress.keys().next().value!)
  }
  const entryOf = (localPath: string) => {
    const entry = registry.get(localPath)
    if (!entry) throw new Error(translate("srvConnection.upload.changed", { name: localPath.split("/").pop() ?? localPath }))
    return entry
  }

  return {
    async upload({ dir, localPath, key }) {
      const entry = entryOf(localPath)
      if (entry.kind === "dir") throw new Error(translate("srvConnection.fileManager.cannotUpload", { name: entry.name }))
      const { file } = entry
      track(key, { received: 0, size: file.size, state: "uploading" })
      try {
        if (file.size === 0) {
          const created = await call("mutation", "fileManager.createFile", { dir, name: file.name, text: "" })
          track(key, { received: 0, size: 0, state: "done" })
          return created
        }
        const asset = await uploadFile(file, { kind: FILE_UPLOAD_KIND, ownerType: FILE_UPLOAD_OWNER, ownerId: "drive", name: file.name }, deps, {
          onProgress: (received) => track(key, { received, size: file.size, state: "uploading" }),
        })
        track(key, { received: file.size, size: file.size, state: "publishing" })
        const imported = await call("mutation", "fileManager.importUpload", { uploadId: asset.id, dir, name: file.name })
        track(key, { received: file.size, size: file.size, state: "done" })
        registry.release(localPath)
        return imported
      } catch (error) {
        track(key, { received: 0, size: file.size, state: "failed", error: error instanceof Error ? error.message : String(error) })
        throw error
      }
    },

    progress: (keys) => Object.fromEntries(keys.flatMap((key) => (progress.has(key) ? [[key, progress.get(key)!]] : []))),

    async uploadStudioAudio({ localPath }, signal) {
      const entry = entryOf(localPath)
      if (entry.kind === "dir") throw new Error(translate("srvConnection.fileManager.cannotUpload", { name: entry.name }))
      if (entry.file.size > STUDIO_AUDIO_UPLOAD_BYTES_MAX) {
        throw new Error(translate("srvConnection.upload.audioTooLarge", { name: entry.file.name, mb: Math.round(STUDIO_AUDIO_UPLOAD_BYTES_MAX / 1024 / 1024) }))
      }
      const asset = await uploadFile(entry.file, { kind: STUDIO_AUDIO_INPUT_KIND, ownerType: STUDIO_OWNER, ownerId: STUDIO_OWNER, name: entry.file.name }, deps, { signal })
      registry.release(localPath)
      return { assetId: asset.id }
    },
  }
}
