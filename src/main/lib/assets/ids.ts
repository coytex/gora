/**
 * Asset identity helpers with no database or runtime imports, so the backfill
 * (which runs inside `initDatabase`) and the schema-free parts of the asset
 * layer can share them without import cycles.
 */
import { randomBytes } from "node:crypto"
import { ASSET_ID_PATTERN } from "./confine"

export const GORA_ASSET_SCHEME = "gora-asset"

/** Asset kinds the app uses today (each is a directory under the assets root). */
export const DIARY_ATTACHMENT_KIND = "diary-attachment"
export const SPACE_SOURCE_KIND = "space-source"
export const PROJECT_ICON_KIND = "project-icon"
/** Pictures pasted into a chat (owner_type sub-chat, owner_id the sub-chat): referenced from a `data-image` part by `assetId`. */
export const CHAT_IMAGE_KIND = "chat-image"
export const CHAT_IMAGE_OWNER = "sub-chat"

/**
 * `assets.owner_type` values (owner_id = the owning row's id). Defined here,
 * import-free, so the desktop's upload half (server-connection/split) can
 * stage uploads with the same identity the domain modules verify on commit.
 */
export const DIARY_ATTACHMENT_OWNER = "diary-entry"
export const SPACE_SOURCE_OWNER = "space"
export const PROJECT_ICON_OWNER = "project"
/** Markdown-import pictures: owned by an import batch, referenced as gora-asset:// from the entry. */
export const DIARY_IMPORT_OWNER = "diary-import"

export function assetUrl(id: string): string {
  return `${GORA_ASSET_SCHEME}://${id}`
}

/** `gora-asset://<id>` (also `gora-asset://<id>/` and `gora-asset:///<id>`) → id, else null. */
export function parseAssetUrl(url: unknown): string | null {
  if (typeof url !== "string") return null
  const match = /^gora-asset:\/\/\/?([^/?#]+)\/?(?:[?#].*)?$/i.exec(url.trim())
  if (!match) return null
  const id = match[1]!.toLowerCase()
  return ASSET_ID_PATTERN.test(id) ? id : null
}

/** Lowercase base36 timestamp + 16 hex random chars: sortable, URL/host safe. */
export function createAssetId(): string {
  return `${Date.now().toString(36)}${randomBytes(8).toString("hex")}`
}

/** File-manager uploads: staged as an asset, then published into the shared tree and removed. */
export const FILE_UPLOAD_KIND = "file-upload"
export const FILE_UPLOAD_OWNER = "file-manager"

/** Person profile photos (owner_type person). */
export const PERSON_PHOTO_KIND = "person-photo"
export const PERSON_PHOTO_OWNER = "person"

/**
 * «Студия» (src/main/lib/studio): pictures and videos the owner generated (owner_type studio, owner_id the generation) and
 * the reference pictures he added for a generation (owner_type studio, no owner_id: they outlive any one generation).
 * Not mapped to a device area: only the owner's devices read them.
 */
export const STUDIO_IMAGE_KIND = "studio-image"
export const STUDIO_VIDEO_KIND = "studio-video"
export const STUDIO_INPUT_KIND = "studio-input"
/** Generated speech, music and sound effects; and the audio or video file given for a transcript. Owner-only, like the rest. */
export const STUDIO_AUDIO_KIND = "studio-audio"
export const STUDIO_AUDIO_INPUT_KIND = "studio-input-audio"
export const STUDIO_OWNER = "studio"
