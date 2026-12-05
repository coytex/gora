/**
 * An authenticated fetch of a server path for the web build's own HTTP calls (uploads, tickets, downloads).
 *
 * The device token goes as `Authorization: Bearer` while the login is a token (phase 1); the cookie session of the auth
 * stream is sent by the browser itself (`credentials: same-origin`), so this works with either, or both.
 */
import { authHeaders, getLogin } from "./session"

export function webFetch(path: string, init: RequestInit = {}, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const headers = new Headers(init.headers)
  for (const [name, value] of Object.entries(authHeaders(getLogin()))) if (!headers.has(name)) headers.set(name, value)
  return fetchImpl(path, { credentials: "same-origin", ...init, headers })
}
