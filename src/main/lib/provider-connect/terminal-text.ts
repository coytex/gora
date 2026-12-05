/**
 * Helpers for reading interactive CLI output (Claude `setup-token`,
 * `kimi login`, installers) captured from a pseudo-terminal.
 */

// OSC sequences (ESC ] ... BEL | ESC \), e.g. OSC 8 hyperlinks and titles.
const OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
// CSI sequences (ESC [ ... final byte) and two-byte ESC sequences.
const CSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]/g
const ESC_RE = /\x1b[@-Z\\-_]/g
// Cursor-forward (ESC [ n C) is how Ink renders spaces; keep them as spaces.
const CURSOR_FORWARD_RE = /\x1b\[(\d*)C/g

export function stripAnsi(raw: string): string {
  return raw
    .replace(OSC_RE, "")
    .replace(CURSOR_FORWARD_RE, (_m, n: string) => " ".repeat(Math.min(Number(n) || 1, 200)))
    .replace(CSI_RE, "")
    .replace(ESC_RE, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
}

const OSC8_URL_RE = /\x1b\]8;[^;\x07\x1b]*;(https?:\/\/[^\x07\x1b]+)(?:\x07|\x1b\\)/g
const PLAIN_URL_RE = /https?:\/\/[^\s\x1b\x07"'<>()[\]{}]+/g

/** URLs in order of appearance, de-duplicated. OSC 8 links are preferred. */
export function extractUrls(raw: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const push = (url: string) => {
    const clean = url.replace(/[.,;:!?]+$/, "")
    if (!clean || seen.has(clean)) return
    seen.add(clean)
    out.push(clean)
  }
  for (const match of raw.matchAll(OSC8_URL_RE)) push(match[1]!)
  const withoutOsc = raw.replace(OSC_RE, " ")
  for (const match of withoutOsc.matchAll(PLAIN_URL_RE)) push(match[0])
  return out
}

/**
 * Device-flow user code (RFC 8628), e.g. "ABCD-EFGH". Only looks near a
 * "code" label so random uppercase words are not mistaken for a code.
 */
export function extractDeviceCode(text: string): string | null {
  // An explicit label ("one-time code", "user code", "device code") is enough
  // on its own: Codex's device-auth codes can be letters only. A bare "code"
  // label needs a digit or a separator so prose is not mistaken for a code.
  const labels = /(?:(one[\s-]*time\s*|user[\s_-]*|verification\s*|device\s*)code|code)\s*(?:\(expires[^)]*\))?\s*[:：=]?\s*/gi
  for (const label of text.matchAll(labels)) {
    const explicit = Boolean(label[1])
    const after = text.slice(label.index! + label[0].length, label.index! + label[0].length + 40)
    const match = after.match(/^([A-Z0-9]{3,5}(?:-[A-Z0-9]{3,5})+|[A-Z0-9]{6,10})(?![A-Za-z0-9])/)
    if (match && (explicit || /[0-9-]/.test(match[1]!))) return match[1]!
  }
  return null
}

const SECRET_RE = /\bsk-[A-Za-z0-9_-]{20,}/g

/**
 * Hide credentials a CLI echoes (Claude's `sk-ant-oat01-…` token, API keys)
 * before output leaves the process that owns the credential store: the
 * session view travels to the renderer and, in server mode, to the device.
 */
export function redactSecrets(text: string): string {
  return text.replace(SECRET_RE, (match) => `${match.slice(0, 7)}…[redacted]`)
}

/** Long-lived Claude OAuth token printed by `claude setup-token`. */
export function extractClaudeOAuthToken(text: string): string | null {
  const match = text.match(/sk-ant-oat\d{2}-[A-Za-z0-9_-]{20,}/)
  return match ? match[0] : null
}

/** Keep the tail of a growing log so long sessions stay bounded. */
export function appendBounded(current: string, chunk: string, max = 64_000): string {
  const next = current + chunk
  return next.length > max ? next.slice(next.length - max) : next
}
