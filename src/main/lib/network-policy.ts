export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "")
  return host === "localhost" || host === "127.0.0.1" || host === "::1"
}

export interface ServiceUrlPolicyOptions {
  /**
   * Permit plain http: to non-loopback hosts. Off by default because these
   * URLs carry bearer credentials; only callers that explicitly accept the
   * risk (e.g. a user-configured LAN gateway) should opt in.
   */
  allowInsecureHttp?: boolean
}

export function assertServiceUrlAllowed(
  rawUrl: string,
  options: ServiceUrlPolicyOptions = {},
): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error("Invalid remote URL")
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Only HTTP(S) remote URLs are allowed")
  }

  if (
    parsed.protocol === "http:" &&
    !options.allowInsecureHttp &&
    !isLoopbackHostname(parsed.hostname)
  ) {
    throw new Error(
      "Plain HTTP is only allowed for localhost; use an HTTPS remote URL",
    )
  }

  return parsed
}
