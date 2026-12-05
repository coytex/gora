import { translate } from "../../../lib/i18n"

export interface AttachmentCounts {
  images?: number
  files?: number
  quotes?: number
  pasted?: number
  code?: number
}

/**
 * Russian summary of a message's attachments, e.g. ["2 изображения", "выделенный текст"].
 * A single item is named without the count.
 */
export function attachmentSummaryParts({
  images = 0,
  files = 0,
  quotes = 0,
  pasted = 0,
  code = 0,
}: AttachmentCounts): string[] {
  const parts: string[] = []
  if (images > 0) {
    parts.push(images === 1 ? translate("chat.attachments.images.single") : translate("chat.attachments.images.count", { count: images }))
  }
  if (files > 0) {
    parts.push(files === 1 ? translate("chat.attachments.files.single") : translate("chat.attachments.files.count", { count: files }))
  }
  if (quotes > 0) {
    parts.push(quotes === 1 ? translate("chat.attachments.quotes.single") : translate("chat.attachments.quotes.count", { count: quotes }))
  }
  if (pasted > 0) {
    parts.push(pasted === 1 ? translate("chat.attachments.pasted.single") : translate("chat.attachments.pasted.count", { count: pasted }))
  }
  if (code > 0) {
    parts.push(code === 1 ? translate("chat.attachments.code.single") : translate("chat.attachments.code.count", { count: code }))
  }
  return parts
}

/** One line for an attachment-only message: "2 изображения, выделенный текст" with a capital first letter. */
export function attachmentSummary(counts: AttachmentCounts): string {
  const text = attachmentSummaryParts(counts).join(", ")
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : ""
}
