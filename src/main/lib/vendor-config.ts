/**
 * Where a customer install reports to the vendor. One place: the constant below, overridable by the
 * `GORA_VENDOR_URL` environment variable. Empty until the vendor domain is assigned, which keeps every
 * upstream sender inactive.
 */
export const GORA_VENDOR_URL = ""

/** The vendor's base URL without a trailing slash; null when none is configured or it is not a valid URL. */
export function vendorEndpoint(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = (env.GORA_VENDOR_URL ?? GORA_VENDOR_URL).trim()
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) return null
    return url.origin + url.pathname.replace(/\/+$/, "")
  } catch {
    return null
  }
}
