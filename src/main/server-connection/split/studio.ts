/**
 * `studio.uploadAudioInput` desktop half: a recording (or a video, for its sound) on the Mac is streamed to the server through
 * the resumable /uploads API as a `studio-input-audio` asset; the renderer then calls `studio.addAudioInput` with the id, so
 * the bytes never travel through tRPC. The checks (sniff, probe, length) are the server's; the 200 MB cap is this side's.
 */
import { stat } from "node:fs/promises"
import { basename } from "node:path"
import { z } from "zod"
import { STUDIO_AUDIO_INPUT_KIND, STUDIO_OWNER } from "../../lib/assets/ids"
import { tm } from "../../lib/i18n"
import { publicProcedure } from "../../lib/trpc"
import type { SplitProcedureFactories } from "./types"
import { uploadFileAsset } from "./upload-client"

/** The most one transcript upload takes (the plan's cap, tighter than the contract's 2 GiB). */
export const STUDIO_AUDIO_UPLOAD_BYTES_MAX = 200 * 1024 * 1024

export const studioSplit: SplitProcedureFactories = {
  "studio.uploadAudioInput": (deps) =>
    publicProcedure.input(z.object({ localPath: z.string().min(1).max(4096) })).mutation(async ({ input }) => {
      const info = await stat(input.localPath)
      if (info.isFile() && info.size > STUDIO_AUDIO_UPLOAD_BYTES_MAX) {
        throw new Error(tm("srvConnection.upload.audioTooLarge", { name: basename(input.localPath), mb: Math.round(STUDIO_AUDIO_UPLOAD_BYTES_MAX / 1024 / 1024) }))
      }
      const asset = await uploadFileAsset(deps, input.localPath, { kind: STUDIO_AUDIO_INPUT_KIND, ownerType: STUDIO_OWNER, ownerId: STUDIO_OWNER })
      return { assetId: asset.id }
    }),
}
