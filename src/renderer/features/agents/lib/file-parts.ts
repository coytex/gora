/**
 * `data-file` message parts: documents the owner attached in the composer,
 * already stored as assets (`chatFiles.upload`). The server copies them into
 * the worktree before the turn (main/lib/runs/engine.ts). A file whose upload
 * has not produced an asset id yet (or failed) carries nothing the agent could
 * open, so it is left out.
 */
export interface DataFilePart {
  type: "data-file"
  data: { assetId: string; filename: string; mediaType?: string; size?: number }
}

export interface AttachableFile {
  assetId?: string
  filename: string
  mediaType?: string
  type?: string
  size?: number
  isLoading?: boolean
}

export function toDataFileParts(files: readonly AttachableFile[]): DataFilePart[] {
  const parts: DataFilePart[] = []
  for (const file of files) {
    if (file.isLoading || !file.assetId) continue
    parts.push({ type: "data-file", data: { assetId: file.assetId, filename: file.filename, mediaType: file.mediaType ?? file.type, size: file.size } })
  }
  return parts
}

export type FileAttachment = { assetId: string; filename?: string; mediaType?: string; size?: number }

/** Documents of a user message: `data-file` parts that carry an asset id. */
export function extractFiles(message: { parts?: readonly unknown[] } | undefined): FileAttachment[] {
  if (!message?.parts) return []
  const files: FileAttachment[] = []
  for (const part of message.parts) {
    const value = part as any
    if (value.type === "data-file" && typeof value.data?.assetId === "string" && files.length < 10) {
      files.push({
        assetId: value.data.assetId,
        ...(typeof value.data.filename === "string" ? { filename: value.data.filename } : {}),
        ...(typeof value.data.mediaType === "string" ? { mediaType: value.data.mediaType } : {}),
        ...(typeof value.data.size === "number" ? { size: value.data.size } : {}),
      })
    }
  }
  return files
}

