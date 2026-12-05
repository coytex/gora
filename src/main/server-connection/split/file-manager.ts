/**
 * `fileManager.*` desktop halves: files and folders picked or dropped on the
 * Mac are uploaded through the resumable upload API as `file-upload` assets
 * and published into a server folder by `fileManager.importUpload` (a
 * folder keeps its structure through `relativeDir`); downloads stream
 * `GET /files/raw` (files) or `POST /files/zip` (folders) into ~/Downloads.
 * Mac paths never reach the server.
 *
 * The window's upload tray, Save As, «Открыть в приложении» and drag-out use
 * the transfer queue in `files-transfers.ts` through the `goraFiles` preload
 * bridge (src/main/windows/files-ipc.ts); these procedures stay for callers
 * of the tRPC API.
 */
import { createWriteStream } from "node:fs"
import { mkdir, rename, rm } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import { pipeline } from "node:stream/promises"
import { z } from "zod"
import { FILE_UPLOAD_KIND, FILE_UPLOAD_OWNER } from "../../lib/assets/ids"
import { publicProcedure } from "../../lib/trpc"
import { dialogWindowId, serverMutation, serverQuery } from "./common"
import { checkUploadSource, freeLocalName, macFileName, markQuarantined, serverFilesTransport, walkLocalFolder, zipNameFor } from "./files-transfers"
import type { SplitProcedureFactories } from "./types"
import { uploadFileAsset } from "./upload-client"
import { tm } from "../../lib/i18n"

export { freeLocalName } from "./files-transfers"

export interface UploadProgress { received: number; size: number; state: "uploading" | "publishing" | "done" | "failed"; error?: string }

/** Live progress of uploads started from this Mac, by the renderer's key (bounded). */
const progress = new Map<string, UploadProgress>()
function track(key: string, value: UploadProgress) {
  progress.delete(key)
  progress.set(key, value)
  while (progress.size > 500) progress.delete(progress.keys().next().value!)
}

export const fileManagerSplit: SplitProcedureFactories = {
  "fileManager.pickUploads": (deps) =>
    publicProcedure.mutation(async ({ ctx }) => {
      const picked = await deps.native.pickFiles({ multiple: true, title: tm("srvConnection.fileManager.pickTitle"), windowId: dialogWindowId(ctx) })
      return { paths: picked ?? [] }
    }),

  "fileManager.upload": (deps) =>
    publicProcedure.input(z.object({ dir: z.string().max(4096), localPath: z.string().min(1), key: z.string().max(200) })).mutation(async ({ input }) => {
      // The same check as the transfer queue: no links, nothing that keeps keys (also behind `..` or a linked folder).
      const { path: real, info } = await checkUploadSource(input.localPath)
      // A folder: every file goes into the same structure under `dir` (Finder metadata and links are left out).
      const files = info.isDirectory()
        ? (await walkLocalFolder(real, undefined, basename(input.localPath))).files
        : info.isFile() ? [{ localPath: real, name: basename(input.localPath), relativeDir: "", size: info.size }] : []
      if (!files.length && !info.isDirectory()) throw new Error(tm("srvConnection.fileManager.cannotUpload", { name: basename(input.localPath) }))
      const total = files.reduce((sum, file) => sum + file.size, 0)
      let before = 0
      track(input.key, { received: 0, size: total, state: "uploading" })
      try {
        let last: unknown = info.isDirectory()
          ? await serverMutation(deps, "fileManager.mkdirp", { parent: input.dir, path: basename(input.localPath) })
          : null
        for (const file of files) {
          if (file.size === 0) {
            last = await serverFilesTransport(deps, "server").createEmpty({ dir: input.dir, name: file.name, relativeDir: file.relativeDir || undefined })
            continue
          }
          const asset = await uploadFileAsset(deps, file.localPath, { kind: FILE_UPLOAD_KIND, ownerType: FILE_UPLOAD_OWNER, ownerId: "drive" }, {
            onProgress: (received) => track(input.key, { received: before + received, size: total, state: "uploading" }),
          })
          before += file.size
          track(input.key, { received: before, size: total, state: before >= total ? "publishing" : "uploading" })
          const entry = await serverMutation(deps, "fileManager.importUpload", { uploadId: asset.id, dir: input.dir, name: file.name, ...(file.relativeDir ? { relativeDir: file.relativeDir } : {}) })
          if (!info.isDirectory()) last = entry
        }
        track(input.key, { received: total, size: total, state: "done" })
        return last
      } catch (error) {
        track(input.key, { received: 0, size: total, state: "failed", error: error instanceof Error ? error.message : String(error) })
        throw error
      }
    }),

  "fileManager.uploadProgress": () =>
    publicProcedure.input(z.object({ keys: z.array(z.string().max(200)).max(200) })).query(({ input }) =>
      Object.fromEntries(input.keys.flatMap((key) => (progress.has(key) ? [[key, progress.get(key)!]] : [])))),

  "fileManager.download": (deps) =>
    publicProcedure.input(z.object({ paths: z.array(z.string().max(4096)).min(1).max(1000), reveal: z.boolean().optional() })).mutation(async ({ input }) => {
      const target = join(homedir(), "Downloads")
      await mkdir(target, { recursive: true })
      const transport = serverFilesTransport(deps, "server")
      const metas: Array<{ path: string; name: string; kind: "dir" | "file" }> = []
      for (const path of input.paths) {
        const meta = await serverQuery<{ kind: "dir" | "file"; name: string }>(deps, "fileManager.stat", { path })
        metas.push({ path, name: meta.name, kind: meta.kind })
      }
      const save = async (name: string, open: () => Promise<{ stream: NodeJS.ReadableStream }>) => {
        const destination = join(target, await freeLocalName(target, macFileName(name)))
        const part = `${destination}.part`
        try {
          await pipeline((await open()).stream, createWriteStream(part))
          await markQuarantined(part)
          await rename(part, destination)
        } catch (error) { await rm(part, { force: true }).catch(() => {}); throw error }
        return destination
      }
      const saved: string[] = []
      // Files one by one; folders come as zips (one per folder).
      for (const meta of metas) {
        saved.push(meta.kind === "file"
          ? await save(meta.name, () => transport.read(meta.path))
          : await save(zipNameFor([meta]), () => transport.zip([meta.path], zipNameFor([meta]))))
      }
      if (input.reveal !== false && saved.length) await deps.native.showItemInFolder(saved[saved.length - 1]!)
      return { saved }
    }),
}
