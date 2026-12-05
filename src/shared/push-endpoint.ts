/**
 * A phone registers a UnifiedPush endpoint (the URL of the push server the phone chose) and the server POSTs a content-free wake-up
 * to it. The URL is the phone's word, so it is checked before it is stored and again before every send: https only, no
 * credentials in it, and never a loopback, private or link-local address (the server must not be turned into a way to knock on its
 * own network). QA alone may allow a private address (`GORA_PUSH_ALLOW_PRIVATE=1`).
 */
export const PUSH_ENDPOINT_MAX = 2048

export type EndpointCheck = { ok: true; url: URL } | { ok: false; reason: "invalid" | "scheme" | "credentials" | "private" | "too-long" }

/** True for an IPv4 or IPv6 literal that is not a public unicast address. */
export function isPrivateAddress(address: string): boolean {
  const host = address.replace(/^\[|\]$/g, "").toLowerCase()
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    if ([a, b, Number(v4[3]), Number(v4[4])].some((n) => n > 255)) return true
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19))
    )
  }
  if (!host.includes(":")) return false
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(host)
  if (mapped) return isPrivateAddress(mapped[1]!)
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host)
  if (hexMapped) {
    const hi = parseInt(hexMapped[1]!, 16)
    const lo = parseInt(hexMapped[2]!, 16)
    return isPrivateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`)
  }
  if (host === "::" || host === "::1") return true
  const first = parseInt(host.split(":")[0] || "0", 16)
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00
}

/** A host name that is private by its name alone (the address check happens after DNS, at send time). */
function isPrivateName(host: string): boolean {
  return host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".lan") || !host.includes(".")
}

export function checkPushEndpoint(raw: unknown, options: { allowPrivate?: boolean } = {}): EndpointCheck {
  if (typeof raw !== "string" || raw.length === 0) return { ok: false, reason: "invalid" }
  if (raw.length > PUSH_ENDPOINT_MAX) return { ok: false, reason: "too-long" }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { ok: false, reason: "invalid" }
  }
  if (url.protocol !== "https:" && !(options.allowPrivate && url.protocol === "http:")) return { ok: false, reason: "scheme" }
  if (url.username || url.password) return { ok: false, reason: "credentials" }
  const host = url.hostname.toLowerCase()
  if (!host) return { ok: false, reason: "invalid" }
  if (!options.allowPrivate && (isPrivateAddress(host) || isPrivateName(host))) return { ok: false, reason: "private" }
  return { ok: true, url }
}
