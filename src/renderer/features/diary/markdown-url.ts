export function safeMarkdownUrl(url: string, image = false): string {
  const normalized = url.trim()
  if (/[\u0000-\u0020\u007f]/.test(normalized) || normalized.startsWith("\\")) return ""
  if (/^(https?:|mailto:|#)/i.test(normalized)) return normalized
  if (image && (/^file:\/\//i.test(normalized) || /^data:image\/(png|jpeg|gif|webp);base64,/i.test(normalized))) return normalized
  if (!/^[a-z][a-z\d+.-]*:/i.test(normalized) && !normalized.startsWith("//")) return normalized
  return ""
}

