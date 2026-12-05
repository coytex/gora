/** Evidence logs and command previews pass through here: known secret values and recognizable tokens become `***`. */
const PATTERNS: RegExp[] = [
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g,
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/g,
  /(\b(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|authorization|PGPASSWORD)\b["']?\s*[=:]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s"',;&]+)/gi,
  /(:\/\/[^\s:/@]+:)[^\s@/]+(@)/g,
]

export function redactText(text: string, secretValues: readonly string[] = []): string {
  let out = text
  for (const value of secretValues) if (value.length >= 4) out = out.split(value).join("***")
  for (const re of PATTERNS.slice(0, 6)) out = out.replace(re, "***")
  out = out.replace(PATTERNS[6]!, "$1***").replace(PATTERNS[7]!, "$1***$2")
  return out
}

export function clipTail(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text) <= maxBytes) return text
  const buffer = Buffer.from(text)
  return `[... earlier output cut ...]\n${buffer.subarray(buffer.length - maxBytes).toString("utf8")}`
}

export const lastLines = (text: string, count: number): string => text.replace(/\s+$/, "").split("\n").slice(-count).join("\n")
