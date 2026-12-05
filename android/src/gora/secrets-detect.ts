/**
 * Pure secret detector shared by the server safety net and (copied) the mobile
 * composer. Patterns are tried in order; the first match wins on overlap.
 * Known gaps: all-lowercase hex keys and keys containing "/" or "." are not
 * caught by the generic rule.
 */
import { isReservedName, isValidSecretName } from "./secrets-token"

export type SecretKind =
  | "anthropic" | "openrouter" | "openai" | "github" | "gitlab" | "slack"
  | "aws" | "google" | "jwt" | "pem" | "assignment" | "generic"

export interface SecretDetection {
  kind: SecretKind
  start: number
  end: number
  value: string
  suggestedName: string
}

const BASE_NAMES: Record<SecretKind, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  openai: "OPENAI_API_KEY",
  github: "GITHUB_TOKEN",
  gitlab: "GITLAB_TOKEN",
  slack: "SLACK_TOKEN",
  aws: "AWS_ACCESS_KEY_ID",
  google: "GOOGLE_API_KEY",
  jwt: "JWT_TOKEN",
  pem: "PRIVATE_KEY",
  assignment: "API_KEY",
  generic: "API_KEY",
}

const PATTERNS: { kind: SecretKind; re: RegExp }[] = [
  { kind: "anthropic", re: /(?<![A-Za-z0-9])sk-ant-[A-Za-z0-9_-]{20,}/g },
  { kind: "openrouter", re: /(?<![A-Za-z0-9])sk-or-[A-Za-z0-9_-]{20,}/g },
  { kind: "openai", re: /(?<![A-Za-z0-9])sk-(?:proj-)?[A-Za-z0-9_-]{32,}/g },
  { kind: "github", re: /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{36,}/g },
  { kind: "github", re: /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{50,}/g },
  { kind: "gitlab", re: /(?<![A-Za-z0-9])glpat-[A-Za-z0-9_-]{20,}/g },
  { kind: "slack", re: /(?<![A-Za-z0-9])xox[abprs]-[A-Za-z0-9-]{10,}/g },
  { kind: "aws", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: "google", re: /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}/g },
  { kind: "jwt", re: /(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { kind: "pem", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
]

const ASSIGNMENT_RE =
  /^[ \t]*(?:export[ \t]+)?([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD))[ \t]*=[ \t]*(\S{8,})[ \t]*$/gm

/** Existing references and obvious placeholders are not values. */
function isPlaceholderValue(v: string): boolean {
  return /^(?:\{\{|@\[secret:|\$|<|\[secret:)/.test(v)
}

function entropy(s: string): number {
  const counts = new Map<string, number>()
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  let h = 0
  for (const c of counts.values()) {
    const p = c / s.length
    h -= p * Math.log2(p)
  }
  return h
}

export function looksGeneric(token: string): boolean {
  if (token.length < 24 || token.length > 512) return false
  if (!/^[A-Za-z0-9_\-+=]+$/.test(token)) return false
  if (token.includes("://")) return false
  if (/^(?:\/|\.\/|~)/.test(token)) return false
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token)) return false
  if (/^\d+$/.test(token)) return false
  if (/^[0-9a-fA-F]+$/.test(token) && (token.length === 32 || token.length === 40)) return false
  if (token.length < 40 && !(/[A-Z]/.test(token) && /[a-z]/.test(token) && /\d/.test(token))) return false
  return entropy(token) >= 3.5
}

export function suggestName(kind: SecretKind, taken: Set<string>, base?: string): string {
  let b = base ?? BASE_NAMES[kind]
  if (!isValidSecretName(b) || isReservedName(b)) b = BASE_NAMES[kind]
  if (!taken.has(b)) return b
  for (let i = 2; i < 10_000; i++) {
    const cand = `${b.slice(0, 60)}_${i}`
    if (!taken.has(cand)) return cand
  }
  return `${b.slice(0, 50)}_${Date.now()}`
}

export function detectSecrets(text: string, opts: { genericWhole?: boolean } = {}): SecretDetection[] {
  const found: SecretDetection[] = []
  const overlaps = (s: number, e: number) => found.some(f => s < f.end && e > f.start)
  const add = (kind: SecretKind, start: number, end: number, name?: string) => {
    if (overlaps(start, end)) return
    found.push({ kind, start, end, value: text.slice(start, end), suggestedName: suggestName(kind, new Set(), name) })
  }
  for (const { kind, re } of PATTERNS) {
    re.lastIndex = 0
    for (let m = re.exec(text); m; m = re.exec(text)) add(kind, m.index, m.index + m[0].length)
  }
  ASSIGNMENT_RE.lastIndex = 0
  for (let m = ASSIGNMENT_RE.exec(text); m; m = ASSIGNMENT_RE.exec(text)) {
    let value = m[2]!
    let offset = m[0].lastIndexOf(value)
    if (/^(["']).*\1$/.test(value) && value.length >= 10) {
      value = value.slice(1, -1)
      offset += 1
    }
    if (value.length < 8 || isPlaceholderValue(value)) continue
    add("assignment", m.index + offset, m.index + offset + value.length, m[1])
  }
  if (opts.genericWhole) {
    const trimmed = text.trim()
    if (trimmed && !/\s/.test(trimmed) && looksGeneric(trimmed) && found.length === 0) {
      const start = text.indexOf(trimmed)
      add("generic", start, start + trimmed.length)
    }
  }
  return found.sort((a, b) => a.start - b.start)
}

/** First detection in a pasted text; the generic rule applies to a whole-token paste. */
export function detectPaste(text: string): SecretDetection | null {
  return detectSecrets(text, { genericWhole: true })[0] ?? null
}
