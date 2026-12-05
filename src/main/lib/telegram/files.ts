/**
 * Files in and out. In: a photo or document is downloaded into the chat's folder, a voice message or audio file is
 * transcribed (by whatever speech engine Gora has) and its text is what the agent receives. Out: the files an agent
 * names in its answer (the `gora-asset://` links `send_file` returns) go out as documents; only the chat's own assets.
 */
import { MAX_DOWNLOAD_BYTES, MAX_UPLOAD_BYTES, type TelegramApi } from "./api"
import type { GoraPort, ResolvedTarget } from "./port"
import type { Attachment } from "./router"

export interface ReceivedAttachments {
  /** What a voice message / audio said. */
  transcripts: Array<{ name: string; text: string }>
  /** Saved files and where. */
  files: Array<{ name: string; path: string }>
  /** Attachments that could not be handled, with a short reason key (`tooBig`, `transcribeFailed`, `downloadFailed`). */
  failed: Array<{ name: string; reason: "tooBig" | "transcribeFailed" | "downloadFailed" | "empty" }>
}

export async function receiveAttachments(input: { api: TelegramApi; port: GoraPort; target: ResolvedTarget; attachments: Attachment[] }): Promise<ReceivedAttachments> {
  const out: ReceivedAttachments = { transcripts: [], files: [], failed: [] }
  for (const attachment of input.attachments) {
    if (attachment.size && attachment.size > MAX_DOWNLOAD_BYTES) { out.failed.push({ name: attachment.name, reason: "tooBig" }); continue }
    let data: Buffer
    try {
      const file = await input.api.getFile(attachment.fileId)
      if (!file.file_path) throw new Error("no file path")
      data = await input.api.downloadFile(file.file_path)
    } catch {
      out.failed.push({ name: attachment.name, reason: "downloadFailed" })
      continue
    }
    if (attachment.kind === "voice" || attachment.kind === "audio") {
      try {
        const text = (await input.port.transcribe(data, attachment.mime ?? "audio/ogg")).trim()
        if (text) out.transcripts.push({ name: attachment.name, text })
        else out.failed.push({ name: attachment.name, reason: "empty" })
      } catch {
        out.failed.push({ name: attachment.name, reason: "transcribeFailed" })
      }
      continue
    }
    try {
      out.files.push({ name: attachment.name, path: await input.port.saveIncomingFile(input.target, attachment.name, data) })
    } catch {
      out.failed.push({ name: attachment.name, reason: "downloadFailed" })
    }
  }
  return out
}

/** Asset ids an agent's answer names, in order, without repeats. */
export function assetIdsIn(text: string): string[] {
  const ids: string[] = []
  for (const match of text.matchAll(/gora-asset:\/\/\/?([A-Za-z0-9]+)/g)) {
    const id = match[1]!.toLowerCase()
    if (!ids.includes(id)) ids.push(id)
  }
  return ids.slice(0, 12)
}

export interface OutgoingFile { name: string; mime: string; data: Buffer }

/** The files of the answer that can go out; `tooBig` names those over Telegram's 50 MB. */
export async function collectOutgoingFiles(port: GoraPort, chatId: string, answer: string): Promise<{ files: OutgoingFile[]; tooBig: string[] }> {
  const files: OutgoingFile[] = []
  const tooBig: string[] = []
  for (const id of assetIdsIn(answer)) {
    const asset = await port.readAsset(id, chatId).catch(() => null)
    if (!asset) continue
    if (asset.data.length > MAX_UPLOAD_BYTES) tooBig.push(asset.name)
    else files.push(asset)
  }
  return { files, tooBig }
}
