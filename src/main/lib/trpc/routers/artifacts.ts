/**
 * `artifacts.*`: the metadata of artifacts agents published in a chat. The bytes of a version are an asset
 * (`gora-asset://<id>` / `GET /assets/:id`), never sent through tRPC.
 */
import { z } from "zod"
import { getArtifacts } from "../../artifacts"
import { router, publicProcedure } from "../index"

const assetId = z.string().regex(/^[a-z0-9]{8,64}$/i)

export const artifactsRouter = router({
  /** The artifact a version asset belongs to (null: not an artifact, or already trimmed away). */
  forAsset: publicProcedure.input(z.object({ assetId })).query(({ input }) => getArtifacts().forAsset(input.assetId.toLowerCase())),

  /** This chat's artifacts, newest first. */
  list: publicProcedure.input(z.object({ chatId: z.string().min(1).max(200) })).query(({ input }) => getArtifacts().list(input.chatId)),
})
