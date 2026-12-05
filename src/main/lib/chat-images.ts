/**
 * Chat pictures kept out of the transcript. A pasted image used to live in the
 * sub-chat's JSON as a `data-image` part with its whole base64 payload, so one
 * screenshot made every read, rewrite and sync of the transcript megabytes
 * heavier. On save the payload now goes to the asset store (kind `chat-image`,
 * owner sub-chat) and the part keeps `{ assetId, mediaType, filename, digest }`:
 * the renderer shows it through `gora-asset://<assetId>`, and the engines read
 * the bytes back with `readStoredImageBase64`. Rows saved before this keep
 * their inline payload and keep working (`scripts/compact-transcripts.mjs`
 * moves them).
 */
import { readFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { CHAT_IMAGE_KIND, CHAT_IMAGE_OWNER } from "./assets/ids"
import { getAssetStore } from "./assets/service"

/** Below this a payload stays inline: the reference would not be much smaller. */
export const MIN_EXTERNALIZED_BASE64_CHARS = 2048

const EXTENSION_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/svg+xml": "svg",
}

type AnyRecord = Record<string, unknown>

function isRecord(value: unknown): value is AnyRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function assetName(filename: unknown, mediaType: string): string {
  const ext = EXTENSION_BY_MIME[mediaType.toLowerCase()] ?? "bin"
  let base = typeof filename === "string" && filename.trim() ? filename.trim() : `image.${ext}`
  // The store takes names up to 255 characters.
  if (base.length > 200) base = `image.${ext}`
  return /\.[A-Za-z0-9]{2,5}$/.test(base) ? base : `${base}.${ext}`
}

/** sha256 of the base64 text: what `runs/engine.ts` compares to tell a re-sent message from a new one. */
export function base64Digest(base64Data: string): string {
  return createHash("sha256").update(base64Data).digest("hex")
}

export interface ExternalizeResult {
  messages: unknown[]
  /** Payloads moved to the store. */
  moved: number
}

/**
 * The messages with every inline `data-image` payload moved to the asset store. The input is not
 * modified; the same array comes back when nothing moved. A payload that cannot be stored (no
 * runtime, disk error) stays inline: saving a message never fails over an optimisation.
 */
export function externalizeInlineImages(
  messages: readonly unknown[],
  subChatId: string,
  options: { minChars?: number; store?: () => ReturnType<typeof getAssetStore> } = {},
): ExternalizeResult {
  const minChars = options.minChars ?? MIN_EXTERNALIZED_BASE64_CHARS
  let out: unknown[] | null = null
  let moved = 0
  // The renderer saves its whole in-memory transcript back (inline payloads included): the same
  // picture must map to the asset it already has, not to a new one per save.
  let known: Map<string, string> | null = null
  const knownAssets = (store: ReturnType<typeof getAssetStore>): Map<string, string> => {
    if (known) return known
    known = new Map()
    for (const asset of store.list({ kind: CHAT_IMAGE_KIND, ownerType: CHAT_IMAGE_OWNER, ownerId: subChatId })) {
      if (asset.deletedAt === null && asset.sha256) known.set(`${asset.sha256}:${asset.size}`, asset.id)
    }
    return known
  }
  messages.forEach((message, messageIndex) => {
    if (!isRecord(message) || !Array.isArray(message.parts)) return
    const source: unknown[] = message.parts
    let parts: unknown[] | null = null
    source.forEach((part, partIndex) => {
      if (!isRecord(part) || part.type !== "data-image" || !isRecord(part.data)) return
      const data = part.data
      const base64 = data.base64Data
      const mediaType = data.mediaType
      if (typeof base64 !== "string" || base64.length < minChars || typeof mediaType !== "string") return
      try {
        const store = (options.store ?? getAssetStore)()
        const bytes = Buffer.from(base64, "base64")
        const fingerprint = `${createHash("sha256").update(bytes).digest("hex")}:${bytes.length}`
        let assetId = knownAssets(store).get(fingerprint)
        if (!assetId) {
          assetId = store.createFromBufferSync({
            kind: CHAT_IMAGE_KIND,
            ownerType: CHAT_IMAGE_OWNER,
            ownerId: subChatId,
            name: assetName(data.filename, mediaType),
            mime: mediaType,
            data: bytes,
          }).id
          knownAssets(store).set(fingerprint, assetId)
        }
        const { base64Data: _dropped, ...rest } = data
        void _dropped
        const replaced = {
          ...part,
          data: {
            ...rest,
            assetId,
            mediaType,
            ...(typeof data.filename === "string" ? { filename: data.filename } : {}),
            digest: base64Digest(base64),
          },
        }
        parts ??= source.slice()
        parts[partIndex] = replaced
        moved += 1
      } catch {
        /* stays inline */
      }
    })
    if (parts) {
      out ??= messages.slice()
      out[messageIndex] = { ...message, parts }
    }
  })
  return { messages: out ?? (messages as unknown[]), moved }
}

/** Base64 of a stored `data-image` part's `data`: the inline payload, else the asset's bytes; null when neither is there. */
export function readStoredImageBase64(data: unknown): string | null {
  if (!isRecord(data)) return null
  if (typeof data.base64Data === "string") return data.base64Data
  if (typeof data.assetId !== "string") return null
  try {
    const file = getAssetStore().resolveFile(data.assetId)
    return file ? readFileSync(file.path).toString("base64") : null
  } catch {
    return null
  }
}

/** Digest of a stored image part, equal to `base64Digest` of the payload it was saved from. */
export function storedImageDigest(data: unknown): string | null {
  if (!isRecord(data)) return null
  if (typeof data.base64Data === "string") return base64Digest(data.base64Data)
  if (typeof data.digest === "string") return data.digest
  const base64 = readStoredImageBase64(data)
  return base64 === null ? null : base64Digest(base64)
}
