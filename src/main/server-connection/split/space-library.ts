/**
 * `spaceLibrary.sourcesImport` / `sourceOpen` desktop halves (S16): sources
 * are picked on the Mac and uploaded as `space-source` assets the server
 * imports by `uploadId`; opening a source resolves it on the server by
 * identity (link URL or asset id) and the Mac opens the URL or downloads the
 * asset into the desktop cache and opens that copy.
 */
import { basename } from "node:path"
import { stat } from "node:fs/promises"
import { z } from "zod"
import { SPACE_SOURCE_KIND, SPACE_SOURCE_OWNER } from "../../lib/assets/ids"
import { publicProcedure } from "../../lib/trpc"
import { dialogWindowId, serverMutation, serverQuery } from "./common"
import { downloadAssetToCache } from "./download"
import type { SplitProcedureFactories } from "./types"
import { uploadFileAsset, type UploadedAsset } from "./upload-client"
import { tm } from "../../lib/i18n"

/** Same cap as the local importer (space-library.ts). */
const MAX_SOURCE_BYTES = 100 * 1024 * 1024

interface ImportResult {
  canceled: boolean
  items: unknown[]
  errors: Array<{ name: string; message: string }>
}

type OpenResult =
  | { success: true; opened?: true }
  | { success: true; opened: false; kind: "link"; url: string }
  | { success: true; opened: false; assetId: string | null; url: string | null }

export const spaceLibrarySplit: SplitProcedureFactories = {
  "spaceLibrary.sourcesImport": (deps) =>
    publicProcedure.input(z.object({ spaceId: z.string(), uploadId: z.string().optional() })).mutation(async ({ input, ctx }) => {
      if (input.uploadId) return serverMutation(deps, "spaceLibrary.sourcesImport", input)
      const picked = await deps.native.pickFiles({
        multiple: true,
        title: tm("srvConnection.spaceLibrary.pickTitle"),
        windowId: dialogWindowId(ctx),
      })
      const result: ImportResult = { canceled: picked === null, items: [], errors: [] }
      if (!picked) return result
      for (const path of picked) {
        try {
          const info = await stat(path)
          if (!info.isFile() || info.size > MAX_SOURCE_BYTES) throw new Error("Source must be a file no larger than 100 MiB")
          const asset = await uploadFileAsset(deps, path, {
            kind: SPACE_SOURCE_KIND,
            ownerType: SPACE_SOURCE_OWNER,
            ownerId: input.spaceId,
          })
          const imported = await serverMutation<ImportResult>(deps, "spaceLibrary.sourcesImport", {
            spaceId: input.spaceId,
            uploadId: asset.id,
          })
          result.items.push(...(imported.items ?? []))
          result.errors.push(...(imported.errors ?? []))
        } catch (error) {
          result.errors.push({ name: basename(path), message: error instanceof Error ? error.message : String(error) })
        }
      }
      return result
    }),

  "spaceLibrary.sourceOpen": (deps) =>
    publicProcedure.input(z.object({ id: z.string() })).mutation(async ({ input }) => {
      const result = await serverMutation<OpenResult>(deps, "spaceLibrary.sourceOpen", { id: input.id })
      if (!result || result.opened !== false) return result
      if ("kind" in result && result.kind === "link") {
        await deps.native.openExternal(result.url)
        return { ...result, opened: true as const }
      }
      const assetId = "assetId" in result ? result.assetId : null
      if (!assetId) throw new Error("Source file is unavailable on the server")
      const meta = await serverQuery<UploadedAsset | null>(deps, "assets.get", { id: assetId })
      const localPath = await downloadAssetToCache(deps, { id: assetId, name: meta?.name ?? assetId, size: meta?.size })
      await deps.native.openPath(localPath)
      return { ...result, opened: true as const, localPath }
    }),
}
