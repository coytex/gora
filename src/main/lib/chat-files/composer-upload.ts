import { createHash } from "node:crypto"
import { mimeFromName } from "../assets/mime"
import type { AssetStore } from "../assets/service"
import { CHAT_FILE_KIND, CHAT_UPLOAD_OWNER, MAX_CHAT_FILE_BYTES } from "./service"

/** The owner id of composer uploads: one pool, they belong to no chat until a message references them. */
export const COMPOSER_UPLOAD_OWNER_ID = "composer"

export interface StoredUpload { assetId: string; name: string; mime: string; size: number }

/** Store a composer attachment as a chat-file asset, deduplicated by sha256 and name. */
export function storeComposerUpload(store: AssetStore, input: { name: string; mime?: string; data: Buffer }): StoredUpload {
  if (input.data.length > MAX_CHAT_FILE_BYTES) throw new Error(`The file is over ${MAX_CHAT_FILE_BYTES / 1048576} MB`)
  const sha256 = createHash("sha256").update(input.data).digest("hex")
  const name = input.name.trim() || "file"
  const existing = store.list({ kind: CHAT_FILE_KIND, ownerType: CHAT_UPLOAD_OWNER, ownerId: COMPOSER_UPLOAD_OWNER_ID })
    .find((record) => record.sha256 === sha256 && record.name === name && store.resolveFile(record.id))
  const record = existing ?? store.createFromBufferSync({
    kind: CHAT_FILE_KIND, ownerType: CHAT_UPLOAD_OWNER, ownerId: COMPOSER_UPLOAD_OWNER_ID, name,
    mime: mimeFromName(name, input.mime), data: input.data,
  })
  return { assetId: record.id, name: record.name, mime: record.mime, size: record.size }
}
