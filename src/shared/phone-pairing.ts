/**
 * One-scan phone pairing: the access-key / QR payload shared between the
 * desktop (which builds it) and Gora Mobile (which decodes it).
 * Design: openspec/changes/add-phone-pairing/design.md §1.
 *
 * The payload carries ONLY two one-time codes and public identity — never a
 * private key and never the tunnel user's secret (`gora-tunnel` is a
 * well-known account name, not a secret). Both codes are single-use and
 * short-lived, so a leaked-but-spent/expired QR grants nothing.
 *
 * Wire form: `gora-pair:` + base64url(JSON). base64url keeps the string
 * URL-safe and copy/paste-safe, and the encode/decode here work in both the
 * Electron renderer (no Node Buffer under contextIsolation) and Node.
 */

export const PAIRING_URI_SCHEME = "gora-pair:"
export const PAIRING_PAYLOAD_VERSION = 2 as const

/** Decoded `gora-pair:` payload (version 2). No secret beyond the two one-time codes. */
export interface PairingPayloadV2 {
  v: typeof PAIRING_PAYLOAD_VERSION
  /** SSH host the phone reaches (the server's public SSH endpoint). */
  host: string
  /** SSH port (defaults to 22 when the issuer does not override it). */
  sshPort: number
  /** Stable id of this server installation (health/bootstrap `serverId`). */
  serverId: string
  /** Stable id of the profile's data (bootstrap `profileId`). */
  profileId: string
  /** SSH host-key fingerprint the phone pins before connecting. */
  hostFingerprint: string
  /** Redeemed at `POST /bootstrap` → device token (existing flow). */
  bootstrapCode: string
  /** Redeemed at the host authorizer (`gora-enroll`) → key authorization. */
  pairCode: string
}

/**
 * What `pairing.issue` returns to the desktop. The desktop assembles the
 * `gora-pair:` string itself (so the QR builder stays on the renderer) and
 * shows the countdown against `expiresAt`.
 */
export interface PairingIssueResult {
  host: string
  sshPort: number
  serverId: string
  profileId: string
  hostFingerprint: string
  bootstrapCode: string
  pairCode: string
  /** Epoch ms when the sooner of the two codes expires; drives the countdown. */
  expiresAt: number
}

// `btoa`/`atob` are global in both the Electron renderer and Node 18+, so the
// encode/decode stay dependency-free and work on both the desktop and the
// server without a Node `Buffer` reference the renderer tsconfig may not know.
function toBase64Url(bytes: Uint8Array): string {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function fromBase64Url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/")
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** Build the `gora-pair:` access key from issued fields (desktop side). */
export function encodePairingPayload(fields: Omit<PairingPayloadV2, "v">): string {
  const payload: PairingPayloadV2 = { v: PAIRING_PAYLOAD_VERSION, ...fields }
  const json = JSON.stringify(payload)
  return PAIRING_URI_SCHEME + toBase64Url(new TextEncoder().encode(json))
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0
}

/**
 * Parse and validate a `gora-pair:` access key (Gora Mobile side). Throws on
 * anything malformed, an unknown version or a missing field — the caller shows
 * a "QR не распознан" message rather than attempting a half-formed connection.
 */
export function decodePairingPayload(value: string): PairingPayloadV2 {
  const trimmed = value.trim()
  if (!trimmed.startsWith(PAIRING_URI_SCHEME)) {
    throw new Error("Not a Gora pairing code")
  }
  const encoded = trimmed.slice(PAIRING_URI_SCHEME.length)
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(fromBase64Url(encoded)))
  } catch {
    throw new Error("Pairing code is corrupted")
  }
  if (!parsed || typeof parsed !== "object") throw new Error("Pairing code is corrupted")
  const candidate = parsed as Record<string, unknown>
  if (candidate.v !== PAIRING_PAYLOAD_VERSION) {
    throw new Error(`Unsupported pairing code version: ${String(candidate.v)}`)
  }
  const sshPort = candidate.sshPort
  if (typeof sshPort !== "number" || !Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535) {
    throw new Error("Pairing code has an invalid SSH port")
  }
  for (const field of ["host", "serverId", "profileId", "hostFingerprint", "bootstrapCode", "pairCode"] as const) {
    if (!isNonEmptyString(candidate[field])) throw new Error(`Pairing code is missing ${field}`)
  }
  return {
    v: PAIRING_PAYLOAD_VERSION,
    host: candidate.host as string,
    sshPort,
    serverId: candidate.serverId as string,
    profileId: candidate.profileId as string,
    hostFingerprint: candidate.hostFingerprint as string,
    bootstrapCode: candidate.bootstrapCode as string,
    pairCode: candidate.pairCode as string,
  }
}
