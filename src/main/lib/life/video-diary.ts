import { z } from "zod"
import { createHash } from "node:crypto"
import { eq } from "drizzle-orm"
import { getDatabase } from "../db"
import { diaryAiOperations } from "../db/schema"
import { diaryDraftScope } from "./diary-workspace"
import { createDiaryEntry } from "./diary"
import { addAttachmentFromBase64, deleteEntryMediaFolder, discardAttachmentFiles, type DiaryAttachment } from "./diary-media"
import { VIDEO_DIARY_MAX_BASE64_CHARS, VIDEO_DIARY_MAX_BYTES, VIDEO_DIARY_MAX_SECONDS } from "../../../shared/video-diary"

export const videoDiaryInput = z.object({
  operationId: z.string().uuid(), draftScope: z.string().min(1).max(100), spaceId: z.string().min(1).max(200), title: z.string().trim().min(1).max(1000),
  base64: z.string().min(4).max(VIDEO_DIARY_MAX_BASE64_CHARS), mimeType: z.string().min(1).max(150),
  durationSeconds: z.number().finite().min(0).max(VIDEO_DIARY_MAX_SECONDS + 5),
})
export type SaveVideoDiaryInput = z.infer<typeof videoDiaryInput>

export function validateVideoPayload(input: SaveVideoDiaryInput) {
  const type = input.mimeType.toLowerCase().split(";")[0].trim()
  if (type !== "video/webm" && type !== "video/mp4") throw new Error("Unsupported recorded video format")
  const encoded = input.base64
  if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error("Invalid video data")
  const bytes = encoded.length / 4 * 3 - (encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0)
  if (bytes < 12 || bytes > VIDEO_DIARY_MAX_BYTES) throw new Error("Video size must be between 12 bytes and 64 MiB")
  const header = Buffer.from(encoded.slice(0, 64), "base64")
  if (type === "video/webm" ? header.readUInt32BE(0) !== 0x1a45dfa3 : header.toString("ascii", 4, 8) !== "ftyp") {
    throw new Error("Recorded video container does not match its format")
  }
  return type === "video/webm" ? "webm" : "mp4"
}

export function saveVideoDiary(raw: SaveVideoDiaryInput): { entryId: string } {
  const input = videoDiaryInput.parse(raw)
  if (input.draftScope !== diaryDraftScope()) throw new Error("PROFILE_CHANGED: Return to the original profile before saving this recording")
  const extension = validateVideoPayload(input)
  const db = getDatabase()
  // Reuse the existing durable operation ledger; this namespace is unrelated to AI turns.
  const id = `video-diary:${input.operationId}`
  const hash = createHash("sha256").update(JSON.stringify([input.spaceId, input.title, input.mimeType, input.durationSeconds])).update(input.base64).digest("hex")
  let createdEntryId: string | null = null
  let createdAttachment: DiaryAttachment | null = null
  try {
    return db.transaction(tx => {
      const previous = tx.select().from(diaryAiOperations).where(eq(diaryAiOperations.id, id)).get()
      if (previous) {
        if (previous.requestHash !== hash) throw new Error("Recording operation already used for different content")
        return JSON.parse(previous.result) as { entryId: string }
      }
      const entry = createDiaryEntry({ spaceId: input.spaceId, title: input.title, contentMarkdown: "" })
      createdEntryId = entry.id
      createdAttachment = addAttachmentFromBase64(entry.id, { name: `video-diary.${extension}`, dataBase64: input.base64, mimeType: input.mimeType })
      const result = { entryId: entry.id }
      tx.insert(diaryAiOperations).values({ id, requestHash: hash, result: JSON.stringify(result) }).run()
      return result
    })
  } catch (error) {
    // Only this operation's newly-created asset/directory is eligible for rollback cleanup
    // (the asset row vanished with the transaction, so its bytes are discarded by id).
    if (createdAttachment) discardAttachmentFiles(createdAttachment)
    if (createdEntryId) deleteEntryMediaFolder(createdEntryId)
    throw error
  }
}
