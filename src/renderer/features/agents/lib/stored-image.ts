/**
 * Pictures of a stored user message. A `data-image` part holds its payload
 * inline (`base64Data`, older rows and the message just pasted) or, once the
 * server saved it, `assetId` (the bytes live in the asset store and are shown
 * through `gora-asset://<assetId>`).
 */

export interface StoredImageData {
  base64Data?: unknown
  mediaType?: unknown
  url?: unknown
  assetId?: unknown
  filename?: unknown
}

/** The URL an <img> can show, or "" when the part has nothing to show. */
export function storedImageUrl(data: StoredImageData | null | undefined): string {
  if (!data) return ""
  if (typeof data.base64Data === "string" && data.base64Data && typeof data.mediaType === "string") {
    return `data:${data.mediaType};base64,${data.base64Data}`
  }
  if (typeof data.url === "string" && data.url) return data.url
  if (typeof data.assetId === "string" && data.assetId) return `gora-asset://${data.assetId}`
  return ""
}

export function hasStoredImage(data: StoredImageData | null | undefined): boolean {
  return storedImageUrl(data) !== ""
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error ?? new Error("read failed"))
    reader.onload = () => {
      const result = String(reader.result ?? "")
      resolve(result.slice(result.indexOf(",") + 1))
    }
    reader.readAsDataURL(blob)
  })
}

/** Base64 payload of a stored picture: inline, else fetched from its asset; null when unavailable. */
export async function readStoredImageBase64(data: StoredImageData | null | undefined): Promise<string | null> {
  if (!data) return null
  if (typeof data.base64Data === "string" && data.base64Data) return data.base64Data
  if (typeof data.assetId !== "string" || !data.assetId) return null
  try {
    const response = await fetch(`gora-asset://${data.assetId}`)
    if (!response.ok) return null
    return await blobToBase64(await response.blob())
  } catch {
    return null
  }
}
