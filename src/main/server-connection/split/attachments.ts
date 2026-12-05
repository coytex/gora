/**
 * `diary.addAttachment` desktop half (S16): pick on the Mac (or take the Mac
 * `sourcePath` the renderer dragged in), upload each file as a
 * `diary-attachment` asset owned by the entry, then let the server attach it
 * by `uploadId`. `dataBase64` and `uploadId` inputs carry no Mac path and are
 * forwarded as they are.
 */
import { z } from "zod"
import { DIARY_ATTACHMENT_KIND, DIARY_ATTACHMENT_OWNER } from "../../lib/assets/ids"
import { publicProcedure } from "../../lib/trpc"
import { dialogWindowId, serverMutation } from "./common"
import type { SplitDeps, SplitProcedureFactories } from "./types"
import { uploadFileAsset } from "./upload-client"

const attachmentType = z.enum(["image", "video", "audio", "file"])

const addAttachmentInput = z.union([
  z.object({
    entryId: z.string(),
    sourcePath: z.string().min(1),
    sourceUrl: z.string().optional(),
    type: attachmentType.optional(),
  }),
  z.object({
    entryId: z.string(),
    name: z.string().min(1),
    dataBase64: z.string().min(1).max(280_000_000),
    mimeType: z.string().optional(),
    sourceUrl: z.string().optional(),
  }),
  z.object({ entryId: z.string(), pick: z.literal(true) }),
  z.object({
    entryId: z.string(),
    uploadId: z.string(),
    sourceUrl: z.string().optional(),
    type: attachmentType.optional(),
  }),
])

interface AttachResult {
  canceled: false
  added: unknown[]
  attachments: unknown[]
}

/** Upload every path and attach it; the server's answer lists the entry's attachments. */
async function uploadAndAttach(
  deps: SplitDeps,
  entryId: string,
  paths: string[],
  extra: { sourceUrl?: string; type?: z.infer<typeof attachmentType> },
): Promise<AttachResult> {
  const added: unknown[] = []
  let attachments: unknown[] = []
  for (const path of paths) {
    const asset = await uploadFileAsset(deps, path, {
      kind: DIARY_ATTACHMENT_KIND,
      ownerType: DIARY_ATTACHMENT_OWNER,
      ownerId: entryId,
    })
    const result = await serverMutation<AttachResult>(deps, "diary.addAttachment", {
      entryId,
      uploadId: asset.id,
      ...(extra.sourceUrl ? { sourceUrl: extra.sourceUrl } : {}),
      ...(extra.type ? { type: extra.type } : {}),
    })
    added.push(...(result.added ?? []))
    attachments = result.attachments ?? attachments
  }
  return { canceled: false, added, attachments }
}

export const attachmentsSplit: SplitProcedureFactories = {
  "diary.addAttachment": (deps) =>
    publicProcedure.input(addAttachmentInput).mutation(async ({ input, ctx }) => {
      if ("pick" in input) {
        const picked = await deps.native.pickFiles({
          multiple: true,
          windowId: dialogWindowId(ctx),
          title: "Attach to diary entry",
          buttonLabel: "Attach",
          filters: [
            {
              name: "Media",
              extensions: ["png", "jpg", "jpeg", "gif", "webp", "mp4", "mov", "webm", "mp3", "m4a", "wav", "pdf", "txt"],
            },
            { name: "All Files", extensions: ["*"] },
          ],
        })
        // Cancelled: nothing is asked of the server (the renderer refetches the entry anyway).
        if (!picked) return { canceled: true as const, attachments: [] as unknown[] }
        return uploadAndAttach(deps, input.entryId, picked, {})
      }
      if ("sourcePath" in input) {
        // A Mac path: the bytes go up, never the path.
        return uploadAndAttach(deps, input.entryId, [input.sourcePath], { sourceUrl: input.sourceUrl, type: input.type })
      }
      return serverMutation(deps, "diary.addAttachment", input)
    }),
}
