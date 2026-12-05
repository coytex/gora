/** Whether a base URL points at this machine or a private network (loopback, docker bridge, LAN, `.local`), not at a hosted API. */
export function isPrivateNetworkUrl(baseUrl: string): boolean {
  let host: string
  try { host = new URL(baseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, "") } catch { return false }
  if (host === "localhost" || host === "::1" || host.endsWith(".localhost") || host.endsWith(".local")) return true
  const parts = host.split(".").map(Number)
  if (parts.length === 4 && parts.every(part => Number.isInteger(part) && part >= 0 && part <= 255)) {
    const [a, b] = parts as [number, number, number, number]
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
  }
  return /^(fc|fd)[0-9a-f]{2}:/.test(host)
}
