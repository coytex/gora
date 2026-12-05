/**
 * Well-known API-key shapes. Used by the chat composer to warn before a key
 * is sent into a chat (where it is stored and replayed in plain text) and by
 * the desktop log to keep such strings out of main.log.
 *
 * Conservative on purpose: only prefixes that providers document, with a
 * length no ordinary word reaches. A missed exotic key is cheaper than a
 * warning on normal text.
 */
export interface SecretPattern {
  /** Shown to the owner ("OpenRouter", "GitHub"…); a product name, not translated. */
  kind: string
  pattern: RegExp
}

export const SECRET_PATTERNS: readonly SecretPattern[] = [
  { kind: "Anthropic", pattern: /\bsk-ant-[A-Za-z0-9_-]{24,}/g },
  { kind: "OpenRouter", pattern: /\bsk-or-(?:v1-)?[A-Za-z0-9]{32,}/g },
  // OpenAI project / service-account keys, then the plain `sk-` + 32 or more letters and digits
  // that OpenAI (legacy), DeepSeek, Moonshot/Kimi and others use.
  { kind: "API", pattern: /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{32,}/g },
  { kind: "API", pattern: /\bsk-(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{32,}/g },
  { kind: "GitHub", pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}/g },
  { kind: "GitHub", pattern: /\bgithub_pat_[A-Za-z0-9_]{40,}/g },
  { kind: "AWS", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: "Slack", pattern: /\bxox[abprs]-[A-Za-z0-9-]{20,}/g },
  // Three base64url parts, the first two starting with `eyJ` (a JSON object): a signed token.
  { kind: "JWT", pattern: /\beyJ[A-Za-z0-9_-]{16,}\.eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g },
]

export interface SecretMatch {
  kind: string
  /** Where the match starts and ends in the scanned text. */
  start: number
  end: number
}

/** Key-shaped strings in `text`, in order of appearance, overlapping matches merged. */
export function findSecrets(text: string): SecretMatch[] {
  const found: SecretMatch[] = []
  for (const { kind, pattern } of SECRET_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      found.push({ kind, start: match.index, end: match.index + match[0].length })
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end)
  const merged: SecretMatch[] = []
  for (const match of found) {
    const last = merged[merged.length - 1]
    if (last && match.start < last.end) last.end = Math.max(last.end, match.end)
    else merged.push({ ...match })
  }
  return merged
}

/** `text` with every key-shaped string replaced by `[kind key]`. */
export function redactSecrets(text: string): string {
  const matches = findSecrets(text)
  if (matches.length === 0) return text
  let out = ""
  let at = 0
  for (const match of matches) {
    out += `${text.slice(at, match.start)}[${match.kind} key]`
    at = match.end
  }
  return out + text.slice(at)
}
