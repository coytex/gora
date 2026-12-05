/**
 * Secret references. The canonical form in a stored message is `{{secret:NAME}}`;
 * the desktop editor serializes a secret chip as `@[secret:NAME]`, which the server
 * canonicalizes. A token never carries the value (nor its tail): clients look the
 * `••••last4` up through `secrets.list`.
 */
export const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{1,63}$/

const TOKEN_SRC = "\\{\\{secret:([A-Z][A-Z0-9_]{1,63})\\}\\}"
const MENTION_SRC = "@\\[secret:([A-Z][A-Z0-9_]{1,63})\\]"

const RESERVED_NAMES = new Set([
  "PATH", "HOME", "USER", "SHELL", "PWD", "TMPDIR", "HOST", "HOSTNAME", "PORT",
  "DOCKER_HOST", "NODE_OPTIONS",
])

export function isValidSecretName(name: string): boolean {
  return SECRET_NAME_RE.test(name)
}

/** Names that would shadow process/runtime variables: refused by the store and the router. */
export function isReservedName(name: string): boolean {
  return RESERVED_NAMES.has(name) || name.startsWith("LD_") || name.startsWith("GORA_")
}

export function formatToken(name: string): string {
  return `{{secret:${name}}}`
}

export interface SecretTokenMatch {
  name: string
  start: number
  end: number
}

/** Both `{{secret:NAME}}` and `@[secret:NAME]`, in text order. */
export function parseTokens(text: string): SecretTokenMatch[] {
  const re = new RegExp(`${TOKEN_SRC}|${MENTION_SRC}`, "g")
  const out: SecretTokenMatch[] = []
  for (let m = re.exec(text); m; m = re.exec(text)) {
    out.push({ name: (m[1] ?? m[2])!, start: m.index, end: m.index + m[0].length })
  }
  return out
}

/** `@[secret:NAME]` -> `{{secret:NAME}}`. */
export function canonicalizeTokens(text: string): string {
  return text.replace(new RegExp(MENTION_SRC, "g"), (_m, name: string) => formatToken(name))
}
