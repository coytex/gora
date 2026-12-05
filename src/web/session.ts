/**
 * The browser's login to a gora-server (web version).
 *
 * Cookie mode (the product): the server keeps the credential in an HttpOnly cookie `__Host-gora_web` that page scripts cannot
 * read; the page only learns a csrf value (`GET /web/session`) that it sends as `x-gora-csrf` on every call and in the
 * WebSocket connection params. A cookie WebLogin has `token: ""` and a `csrf`; nothing secret is ever stored by the page.
 * The way in is a pairing request the owner approves on a desktop, a one-time code, or a member's invitation (./login.ts).
 *
 * Header mode (development only, kept for the QA rig and a server without the web module): the device token comes from
 * `POST /bootstrap` or a pasted token, lives in localStorage and goes out as `Authorization: Bearer` / connection params.
 */
export const LOGIN_STORAGE_KEY = "gora-web:login"
export const WEB_PLATFORM = "web"

export interface WebLogin {
  /** The device token (header mode); "" in cookie mode, where the server holds it. */
  token: string
  /** Cookie mode: the value of the `x-gora-csrf` header and of the WebSocket's `csrf` parameter. */
  csrf?: string
  deviceId: string | null
  serverId: string
  profileId: string
  protocolVersion: number
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">

let current: WebLogin | null = null

export function getLogin(): WebLogin | null {
  return current
}

export function setLogin(login: WebLogin | null): void {
  current = login
}

export function parseLogin(raw: string | null): WebLogin | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<WebLogin>
    if (typeof value.token !== "string" || !value.token) return null
    if (typeof value.serverId !== "string" || typeof value.profileId !== "string") return null
    return {
      token: value.token,
      deviceId: typeof value.deviceId === "string" ? value.deviceId : null,
      serverId: value.serverId,
      profileId: value.profileId,
      protocolVersion: typeof value.protocolVersion === "number" ? value.protocolVersion : 1,
    }
  } catch {
    return null
  }
}

export function loadStoredLogin(storage: StorageLike = localStorage): WebLogin | null {
  return parseLogin(storage.getItem(LOGIN_STORAGE_KEY))
}

export function storeLogin(login: WebLogin, storage: StorageLike = localStorage): void {
  storage.setItem(LOGIN_STORAGE_KEY, JSON.stringify(login))
}

export function clearStoredLogin(storage: StorageLike = localStorage): void {
  storage.removeItem(LOGIN_STORAGE_KEY)
}

export function authHeaders(login: WebLogin | null, protocolVersion = 1): Record<string, string> {
  return {
    "x-gora-protocol-version": String(login?.protocolVersion ?? protocolVersion),
    ...(login ? (login.csrf ? { "x-gora-csrf": login.csrf } : { authorization: `Bearer ${login.token}` }) : {}),
  }
}

export class LoginError extends Error {
  constructor(
    readonly kind: "invalid-code" | "invalid-invite" | "locked" | "unreachable" | "rejected" | "device-limit" | "denied" | "expired" | "unsupported",
    message: string,
  ) {
    super(message)
  }
}

interface ServerIds {
  serverId: string
  profileId: string
  protocolVersion: number
}

async function readHealth(fetchImpl: typeof fetch, baseUrl: string): Promise<ServerIds> {
  let response: Response
  try {
    response = await fetchImpl(`${baseUrl}/health`, { cache: "no-store" })
  } catch {
    throw new LoginError("unreachable", "unreachable")
  }
  if (!response.ok) throw new LoginError("unreachable", `health ${response.status}`)
  const body = (await response.json()) as Partial<ServerIds>
  if (typeof body.serverId !== "string" || typeof body.profileId !== "string") throw new LoginError("unreachable", "bad health")
  return { serverId: body.serverId, profileId: body.profileId, protocolVersion: typeof body.protocolVersion === "number" ? body.protocolVersion : 1 }
}

/** Redeem the server's one-time bootstrap code (POST /bootstrap) for a device token. */
export async function redeemBootstrapCode(code: string, deviceLabel: string, fetchImpl: typeof fetch = fetch, baseUrl = ""): Promise<WebLogin> {
  let response: Response
  try {
    response = await fetchImpl(`${baseUrl}/bootstrap`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: code.trim(), deviceLabel, platform: WEB_PLATFORM }),
    })
  } catch {
    throw new LoginError("unreachable", "unreachable")
  }
  if (response.status === 429) throw new LoginError("locked", "locked")
  if (!response.ok) throw new LoginError("invalid-code", `bootstrap ${response.status}`)
  const body = (await response.json()) as Partial<WebLogin>
  if (typeof body.token !== "string" || typeof body.serverId !== "string" || typeof body.profileId !== "string") {
    throw new LoginError("rejected", "bad bootstrap answer")
  }
  return {
    token: body.token,
    deviceId: typeof body.deviceId === "string" ? body.deviceId : null,
    serverId: body.serverId,
    profileId: body.profileId,
    protocolVersion: typeof body.protocolVersion === "number" ? body.protocolVersion : 1,
  }
}

/** A device token the developer already holds (QA): the ids come from /health, the token is verified with runtime.whoami. */
export async function loginWithToken(token: string, fetchImpl: typeof fetch = fetch, baseUrl = ""): Promise<WebLogin> {
  const ids = await readHealth(fetchImpl, baseUrl)
  let response: Response
  try {
    response = await fetchImpl(`${baseUrl}/trpc/runtime.whoami`, {
      headers: { authorization: `Bearer ${token.trim()}`, "x-gora-protocol-version": String(ids.protocolVersion) },
    })
  } catch {
    throw new LoginError("unreachable", "unreachable")
  }
  if (response.status === 401) throw new LoginError("rejected", "token rejected")
  if (!response.ok) throw new LoginError("unreachable", `whoami ${response.status}`)
  let deviceId: string | null = null
  try {
    const body = (await response.json()) as { result?: { data?: { json?: { deviceId?: string } } } }
    deviceId = body.result?.data?.json?.deviceId ?? null
  } catch {
    /* the id is informational */
  }
  return { token: token.trim(), deviceId, ...ids }
}

// ── Cookie mode ──────────────────────────────────────────────────────────────────────────────────────────────────

/** What `GET /web/session` answers for a logged-in browser. */
interface SessionAnswer {
  authenticated?: boolean
  deviceId?: string
  csrf?: string
  serverId?: string
  profileId?: string
  protocolVersion?: number
}

function cookieLoginOf(body: SessionAnswer): WebLogin | null {
  if (!body.authenticated || typeof body.csrf !== "string" || typeof body.serverId !== "string" || typeof body.profileId !== "string") return null
  return {
    token: "",
    csrf: body.csrf,
    deviceId: typeof body.deviceId === "string" ? body.deviceId : null,
    serverId: body.serverId,
    profileId: body.profileId,
    protocolVersion: typeof body.protocolVersion === "number" ? body.protocolVersion : 1,
  }
}

/**
 * Ask the server who this browser is. A WebLogin when the cookie session is alive, null when there is none (401), and a
 * LoginError("unsupported") when the server has no web module (404, a dev proxy): the caller falls back to header mode.
 */
export async function fetchCookieSession(fetchImpl: typeof fetch = fetch, baseUrl = ""): Promise<WebLogin | null> {
  let response: Response
  try {
    response = await fetchImpl(`${baseUrl}/web/session`, { cache: "no-store", credentials: "same-origin" })
  } catch {
    throw new LoginError("unreachable", "unreachable")
  }
  if (response.status === 401) return null
  if (response.status === 404 || response.status === 405) throw new LoginError("unsupported", "no web module")
  if (!response.ok) throw new LoginError("unreachable", `session ${response.status}`)
  try {
    return cookieLoginOf((await response.json()) as SessionAnswer)
  } catch {
    throw new LoginError("unsupported", "bad session answer")
  }
}

async function postJson(fetchImpl: typeof fetch, baseUrl: string, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  try {
    return await fetchImpl(`${baseUrl}${path}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    })
  } catch {
    throw new LoginError("unreachable", "unreachable")
  }
}

function failureOf(response: Response, fallback: LoginError["kind"]): LoginError {
  if (response.status === 429) return new LoginError("locked", "locked")
  if (response.status === 409) return new LoginError("device-limit", "device limit")
  if (response.status === 404 || response.status === 405) return new LoginError("unsupported", "no web module")
  return new LoginError(fallback, `status ${response.status}`)
}

export interface PairingRequest {
  id: string
  secret: string
  /** The short code the browser shows and the owner compares on the desktop. */
  code: string
  expiresAt: number
  invite: { memberName: string } | null
}

/** Ask to be let in (optionally with a member's invitation code). */
export async function startPairing(options: { invite?: string; fetchImpl?: typeof fetch; baseUrl?: string } = {}): Promise<PairingRequest> {
  const response = await postJson(options.fetchImpl ?? fetch, options.baseUrl ?? "", "/web/login/start", options.invite ? { invite: options.invite } : {})
  if (response.status === 401) throw new LoginError("invalid-invite", "invite rejected")
  if (!response.ok) throw failureOf(response, "rejected")
  const body = (await response.json()) as Partial<PairingRequest>
  if (typeof body.id !== "string" || typeof body.secret !== "string" || typeof body.code !== "string") throw new LoginError("rejected", "bad answer")
  return { id: body.id, secret: body.secret, code: body.code, expiresAt: typeof body.expiresAt === "number" ? body.expiresAt : Date.now() + 300_000, invite: body.invite ?? null }
}

/** One poll: "pending", or "approved" (the server has set the cookie). Denied and expired requests throw. */
export async function pollPairing(request: Pick<PairingRequest, "id" | "secret">, options: { fetchImpl?: typeof fetch; baseUrl?: string } = {}): Promise<"pending" | "approved"> {
  const response = await postJson(options.fetchImpl ?? fetch, options.baseUrl ?? "", "/web/login/poll", { id: request.id, secret: request.secret })
  if (!response.ok) throw failureOf(response, "rejected")
  const body = (await response.json()) as { status?: string }
  if (body.status === "approved") return "approved"
  if (body.status === "pending") return "pending"
  if (body.status === "denied") throw new LoginError("denied", "denied")
  throw new LoginError("expired", "expired")
}

/** Redeem a one-time code the owner made: on success the server has set the cookie. */
export async function redeemWebCode(code: string, options: { fetchImpl?: typeof fetch; baseUrl?: string } = {}): Promise<void> {
  const response = await postJson(options.fetchImpl ?? fetch, options.baseUrl ?? "", "/web/login/code", { code: code.trim() })
  if (response.status === 401) throw new LoginError("invalid-code", "code rejected")
  if (!response.ok) throw failureOf(response, "rejected")
}

/** End this browser's session (the device is revoked on the server, the cookie cleared). */
export async function logoutWeb(login: WebLogin | null, options: { fetchImpl?: typeof fetch; baseUrl?: string } = {}): Promise<void> {
  await postJson(options.fetchImpl ?? fetch, options.baseUrl ?? "", "/web/logout", {}, login?.csrf ? { "x-gora-csrf": login.csrf } : {})
}
