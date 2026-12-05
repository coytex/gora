/**
 * Browser sessions of this server (web version, phase 2).
 *
 * A browser is one more device (platform `web`, an `api_devices` row with a token), but its token never reaches page
 * scripts: the server hands it over once, as an HttpOnly cookie `__Host-gora_web` (Secure, SameSite=Strict, Path=/).
 * Every other rule of devices stays: roles, members, revocation (which closes the sockets), the audit list.
 *
 * Ways in (all end in `admit`):
 *   - pairing request   the browser asks (`startRequest`), shows a short code, the owner approves it on a desktop
 *                       (`approve`), the browser collects the cookie with its poll secret (`poll`)
 *   - one-time code     the owner mints a code (`createCode`), the browser redeems it (`redeemCode`): the code is the approval
 *   - invitation        a member's invite code (members.ts) opens a pairing request that belongs to that member; the owner
 *                       still approves the device, the role is the member's
 *
 * Sessions end 14 days after the last use or 30 days after the login, whichever comes first (`sweep`, and on every
 * request). The terminal is closed for every web device until the owner opens it for that device (`setTerminal`).
 *
 * State: `web_devices` (this file creates it: the table is server-local and never synced); pending requests and codes live
 * in memory only, so a restart simply asks the browser to start over. Secrets are stored hashed or not at all.
 */
import type Database from "better-sqlite3"
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto"
import type { IncomingMessage } from "node:http"
import type { DeviceRegistry } from "../auth"
import { MemberError, type MemberStore } from "../members"
import type { DeviceRole } from "../../shared/device-roles"
import { canonicalOrigin, isLoopbackHost, type WebConfig } from "./web-config"
import { RateLimiter } from "./rate-limit"

export const WEB_COOKIE = "__Host-gora_web"
export const WEB_CSRF_HEADER = "x-gora-csrf"
export const WEB_PLATFORM = "web"
export const WEB_IDLE_MS = 14 * 86_400_000
export const WEB_ABSOLUTE_MS = 30 * 86_400_000
export const WEB_REQUEST_TTL_MS = 5 * 60_000
export const WEB_CODE_TTL_OPTIONS_MIN = [5, 10, 30] as const
const MAX_PENDING_REQUESTS = 30
const LAST_SEEN_WRITE_MS = 60_000
/** Letters and digits without the look-alikes (0 O 1 I L). */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

export type WebRole = "owner" | "projects" | "viewer"
export const WEB_ROLES: readonly WebRole[] = ["projects", "viewer", "owner"]

export class WebAuthError extends Error {
  constructor(
    readonly code: "unknown-request" | "not-pending" | "limit" | "locked" | "invalid-code" | "invalid-invite" | "device-limit" | "unavailable" | "unknown-device",
    readonly retryAfterSeconds = 0,
  ) {
    super(code)
    this.name = "WebAuthError"
  }
}

export interface WebServiceOptions {
  sqlite: Database.Database
  registry: DeviceRegistry
  members?: MemberStore
  config: WebConfig
  serverInfo: () => { serverId: string; profileId: string; protocolVersion: number }
  now?: () => number
  log?: (message: string) => void
}

type RequestStatus = "pending" | "approved" | "denied" | "consumed"

interface PendingRequest {
  id: string
  secretHash: string
  code: string
  label: string
  ip: string
  userAgent: string | null
  createdAt: number
  expiresAt: number
  status: RequestStatus
  invite: { id: string; memberId: string; memberName: string; role: string; deviceLimit: number } | null
  /** Set on approval, handed to the browser once (cookie) and dropped: never persisted, never logged. */
  token: string | null
  deviceId: string | null
  /** When an approved request's token is not collected, the device is revoked again. */
  collectBy: number
}

interface PendingCode {
  role: WebRole
  terminalEnabled: boolean
  expiresAt: number
  createdBy: string | null
}

export interface PendingRequestView {
  id: string
  code: string
  label: string
  ip: string
  userAgent: string | null
  createdAt: number
  expiresAt: number
  invite: { memberName: string; role: string } | null
}

export interface WebDeviceView {
  deviceId: string
  label: string
  createdAt: number
  lastSeenAt: number
  idleExpiresAt: number
  absoluteExpiresAt: number
  terminalEnabled: boolean
  ip: string | null
  userAgent: string | null
  via: string
  memberId: string | null
  memberName: string | null
  /** The member behind the browser: below owner the member role replaces the device role (no per-browser switch). */
  memberRole: string | null
  role: DeviceRole
  revokedAt: number | null
}

interface WebDeviceRow {
  device_id: string
  created_at: number
  last_seen_at: number
  terminal_enabled: number
  ip: string | null
  user_agent: string | null
  via: string
}

const sha256 = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex")

function equalHex(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex")
  const right = Buffer.from(b, "hex")
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right)
}

/** Printable, short, no control characters: what the device list shows about a browser. */
const printable = (value: unknown, max: number): string => (typeof value === "string" ? value.replace(/[^\x20-\x7eЀ-ӿ]/g, "").trim().slice(0, max) : "")

/** «Chrome · macOS» from a User-Agent, good enough to tell two browsers apart in the device list. */
export function describeBrowser(userAgent: string | null | undefined, fallback = ""): string {
  const agent = userAgent ?? ""
  const browser = /Edg\//.test(agent) ? "Edge" : /OPR\//.test(agent) ? "Opera" : /Firefox\//.test(agent) ? "Firefox" : /(Chrome|CriOS)\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : ""
  const system = /Android/.test(agent) ? "Android" : /(iPhone|iPad|iPod)/.test(agent) ? "iOS" : /Mac OS X/.test(agent) ? "macOS" : /Windows/.test(agent) ? "Windows" : /Linux/.test(agent) ? "Linux" : ""
  const label = [browser, system].filter(Boolean).join(" · ")
  return label || printable(fallback, 60) || "Браузер" // i18n-ignore: a device label stored on the server, not interface text
}

/** `ABCDE-FGHJK` shape of a one-time code (10 symbols, ~50 bits). */
function newCode(length: number): string {
  let out = ""
  for (let index = 0; index < length; index += 1) out += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  return out
}

const normalizeCode = (value: string): string => value.toUpperCase().replace(/[^A-Z0-9]/g, "")

export class WebAuthService {
  readonly config: WebConfig
  private readonly sqlite: Database.Database
  private readonly registry: DeviceRegistry
  private readonly members: MemberStore | undefined
  private readonly now: () => number
  private readonly log: (message: string) => void
  private readonly serverInfo: WebServiceOptions["serverInfo"]
  private readonly requests = new Map<string, PendingRequest>()
  private readonly codes = new Map<string, PendingCode>()
  private readonly terminalFlags = new Map<string, boolean>()
  private readonly lastSeenWrites = new Map<string, number>()
  /** Login attempts per client address. */
  private readonly startLimiter: RateLimiter
  private readonly pollLimiter: RateLimiter
  private readonly codeFailures: RateLimiter
  private sweepTimer: ReturnType<typeof setInterval> | null = null

  constructor(options: WebServiceOptions) {
    this.config = options.config
    this.sqlite = options.sqlite
    this.registry = options.registry
    this.members = options.members
    this.serverInfo = options.serverInfo
    this.now = options.now ?? Date.now
    this.log = options.log ?? ((message) => console.log(message))
    this.startLimiter = new RateLimiter(8, 10 * 60_000, this.now)
    this.pollLimiter = new RateLimiter(200, 60_000, this.now)
    this.codeFailures = new RateLimiter(6, 10 * 60_000, this.now)
    this.sqlite.exec(`CREATE TABLE IF NOT EXISTS web_devices (
      device_id TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      terminal_enabled INTEGER NOT NULL DEFAULT 0,
      ip TEXT,
      user_agent TEXT,
      via TEXT NOT NULL
    )`)
    for (const row of this.sqlite.prepare("SELECT device_id, terminal_enabled FROM web_devices").all() as Array<{ device_id: string; terminal_enabled: number }>) {
      this.terminalFlags.set(row.device_id, row.terminal_enabled === 1)
    }
    // The terminal is closed for every browser device unless the owner opened it for that very device.
    this.registry.addRoleGuard((device, role) => {
      if (device.platform !== WEB_PLATFORM || this.terminalFlags.get(device.id) === true) return role
      return { ...role, denyAreas: [...new Set([...(role.denyAreas ?? []), "terminal" as const])] }
    })
  }

  /** Start the periodic sweep (expired sessions, stale requests). */
  start(): void {
    if (this.sweepTimer) return
    this.sweepTimer = setInterval(() => this.sweep(), 60_000)
    this.sweepTimer.unref?.()
  }

  stop(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer)
    this.sweepTimer = null
  }

  // -- origin, csrf, cookie ---------------------------------------------------------------------------------

  /** May a page of `origin` talk to this server with its cookie? Exact allowlist, plus loopback origins on loopback hosts. */
  originAllowed(origin: string | undefined, hostHeader: string | undefined): boolean {
    if (!origin) return false
    const canonical = canonicalOrigin(origin)
    if (!canonical) return false
    if (this.config.origins.includes(canonical)) return true
    try {
      // Cookies ignore ports: a loopback page on another port must not ride the session.
      const originHost = new URL(canonical).host
      return isLoopbackHost(originHost) && isLoopbackHost(hostHeader) && originHost.toLowerCase() === hostHeader!.trim().toLowerCase()
    } catch {
      return false
    }
  }

  /** The value of the `x-gora-csrf` header for a session: derived from its token, readable only through `GET /web/session`. */
  csrfFor(token: string): string {
    return createHmac("sha256", "gora-web-csrf-v1").update(token, "utf8").digest("base64url")
  }

  csrfValid(token: string, presented: string | undefined): boolean {
    if (!presented) return false
    const expected = Buffer.from(this.csrfFor(token), "utf8")
    const given = Buffer.from(presented, "utf8")
    return expected.length === given.length && timingSafeEqual(expected, given)
  }

  /** The session cookie's token, or null. */
  cookieToken(req: IncomingMessage): string | null {
    const header = req.headers.cookie
    if (typeof header !== "string") return null
    for (const part of header.split(";")) {
      const eq = part.indexOf("=")
      if (eq === -1) continue
      if (part.slice(0, eq).trim() !== WEB_COOKIE) continue
      const value = part.slice(eq + 1).trim()
      return /^[A-Za-z0-9_-]{16,512}$/.test(value) ? value : null
    }
    return null
  }

  sessionCookie(token: string): string {
    return `${WEB_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(WEB_ABSOLUTE_MS / 1000)}`
  }

  clearCookie(): string {
    return `${WEB_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`
  }

  /**
   * Client address: the socket peer, or with GORA_WEB_TRUST_PROXY the last X-Forwarded-For entry when the peer is a
   * loopback/private one (a proxy on this machine or its Docker bridge).
   */
  clientIp(req: IncomingMessage): string {
    const peer = (req.socket.remoteAddress ?? "unknown").replace(/^::ffff:/, "")
    if (this.config.trustProxy && isPrivateAddress(peer)) {
      const forwarded = req.headers["x-forwarded-for"]
      const value = Array.isArray(forwarded) ? forwarded[forwarded.length - 1] : forwarded
      const last = value?.split(",").pop()?.trim().replace(/^::ffff:/, "")
      if (last && /^[0-9a-fA-F:.]{2,45}$/.test(last)) return last
    }
    return peer
  }

  /** True when the request reached us over https (a trusted proxy says so) or the operator forces HSTS. */
  secureTransport(req: IncomingMessage): boolean {
    if (this.config.hsts) return true
    if (!this.config.trustProxy || !isPrivateAddress((req.socket.remoteAddress ?? "").replace(/^::ffff:/, ""))) return false
    const proto = req.headers["x-forwarded-proto"]
    return (Array.isArray(proto) ? proto[0] : proto)?.split(",").pop()?.trim() === "https"
  }

  // -- sessions ---------------------------------------------------------------------------------------------

  private webRow(deviceId: string): WebDeviceRow | undefined {
    return this.sqlite.prepare("SELECT * FROM web_devices WHERE device_id = ?").get(deviceId) as WebDeviceRow | undefined
  }

  /**
   * The device behind a cookie token, or null: unknown, revoked, not a browser session of ours, or past the idle or
   * absolute limit (the device is then revoked, which also closes its sockets). Counts the use.
   */
  authenticateCookie(token: string): { id: string } | null {
    const device = this.registry.authenticate(token)
    if (!device || device.platform !== WEB_PLATFORM) return null
    const row = this.webRow(device.id)
    if (!row) return null
    const at = this.now()
    if (at - row.last_seen_at > WEB_IDLE_MS || at - row.created_at > WEB_ABSOLUTE_MS) {
      this.expire(device.id, at - row.created_at > WEB_ABSOLUTE_MS ? "absolute" : "idle")
      return null
    }
    const last = this.lastSeenWrites.get(device.id) ?? 0
    if (at - last >= LAST_SEEN_WRITE_MS) {
      this.lastSeenWrites.set(device.id, at)
      this.sqlite.prepare("UPDATE web_devices SET last_seen_at = ? WHERE device_id = ?").run(at, device.id)
    }
    return { id: device.id }
  }

  private expire(deviceId: string, reason: "idle" | "absolute"): void {
    try {
      this.registry.revoke(deviceId)
      this.registry.recordAudit({ actorDeviceId: null, action: "revoked", targetKind: "device", targetId: deviceId, detail: { reason: `web-session-${reason}` } })
    } catch (error) {
      this.log(`[web] could not expire a session: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** What `GET /web/session` tells the page about its own session. */
  sessionInfo(token: string): null | {
    deviceId: string
    csrf: string
    serverId: string
    profileId: string
    protocolVersion: number
    terminalEnabled: boolean
    idleExpiresAt: number
    absoluteExpiresAt: number
  } {
    const device = this.authenticateCookie(token)
    if (!device) return null
    const row = this.webRow(device.id)
    if (!row) return null
    const info = this.serverInfo()
    return {
      deviceId: device.id,
      csrf: this.csrfFor(token),
      serverId: info.serverId,
      profileId: info.profileId,
      protocolVersion: info.protocolVersion,
      terminalEnabled: row.terminal_enabled === 1,
      idleExpiresAt: row.last_seen_at + WEB_IDLE_MS,
      absoluteExpiresAt: row.created_at + WEB_ABSOLUTE_MS,
    }
  }

  /** "Выйти": the session ends here for good (the device is revoked). */
  logout(token: string): boolean {
    const device = this.registry.authenticate(token)
    if (!device || device.platform !== WEB_PLATFORM) return false
    try {
      this.registry.revokeGuarded(device.id, device.id)
    } catch {
      this.registry.revoke(device.id)
    }
    return true
  }

  /** Expire old sessions, drop stale requests, revoke approvals nobody collected. */
  sweep(): void {
    const at = this.now()
    for (const row of this.sqlite.prepare("SELECT * FROM web_devices").all() as WebDeviceRow[]) {
      const device = this.registry.get(row.device_id)
      if (!device || device.revokedAt !== null) continue
      if (at - row.created_at > WEB_ABSOLUTE_MS) this.expire(row.device_id, "absolute")
      else if (at - row.last_seen_at > WEB_IDLE_MS) this.expire(row.device_id, "idle")
    }
    for (const [id, request] of this.requests) {
      if (request.status === "approved" && request.collectBy <= at) {
        if (request.deviceId) this.registry.revoke(request.deviceId)
        this.requests.delete(id)
      } else if (request.status === "pending" && request.expiresAt <= at) {
        this.dropRequest(request)
      } else if ((request.status === "denied" || request.status === "consumed") && request.expiresAt + 60_000 <= at) {
        this.requests.delete(id)
      }
    }
    for (const [hash, code] of this.codes) if (code.expiresAt <= at) this.codes.delete(hash)
  }

  private dropRequest(request: PendingRequest): void {
    if (request.invite) this.members?.releaseInvite(request.invite.id)
    this.requests.delete(request.id)
  }

  // -- admitting a browser ----------------------------------------------------------------------------------

  private admit(input: { label: string; role: WebRole; terminalEnabled: boolean; ip: string | null; userAgent: string | null; via: string; memberId?: string; actorDeviceId: string | null; extra?: Record<string, unknown> }): { deviceId: string; token: string } {
    // A member's browser takes the member's role (the device itself is unrestricted); the owner's takes the one chosen.
    const restriction: DeviceRole = { preset: input.memberId ? "owner" : input.role }
    const { device, token } = this.registry.create({ label: input.label, platform: WEB_PLATFORM, role: restriction, ...(input.memberId ? { memberId: input.memberId } : {}) })
    const at = this.now()
    this.sqlite
      .prepare("INSERT INTO web_devices (device_id, created_at, last_seen_at, terminal_enabled, ip, user_agent, via) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(device.id, at, at, input.terminalEnabled ? 1 : 0, input.ip, input.userAgent, input.via)
    this.terminalFlags.set(device.id, input.terminalEnabled)
    this.registry.invalidateRoles()
    try {
      this.registry.recordAudit({
        actorDeviceId: input.actorDeviceId,
        action: "paired",
        targetKind: "device",
        targetId: device.id,
        detail: { label: device.label, platform: WEB_PLATFORM, via: input.via, role: input.memberId ? "member" : input.role, memberId: device.memberId, terminal: input.terminalEnabled, ...(input.extra ?? {}) },
      })
    } catch (error) {
      this.log(`[web] could not record a pairing in the audit list: ${error instanceof Error ? error.message : String(error)}`)
    }
    this.log(`[web] Browser device ${device.id} admitted (${input.via})`)
    return { deviceId: device.id, token }
  }

  // -- pairing requests -------------------------------------------------------------------------------------

  /** A browser asks to be let in. Throws WebAuthError (limit, locked, invalid-invite, device-limit). */
  startRequest(input: { ip: string; userAgent: string | null; invite?: string }): { id: string; secret: string; code: string; expiresAt: number; invite: { memberName: string } | null } {
    const wait = this.startLimiter.hit(input.ip)
    if (wait > 0) throw new WebAuthError("limit", wait)
    this.sweep()
    if (this.requests.size >= MAX_PENDING_REQUESTS) throw new WebAuthError("limit", 60)
    let invite: PendingRequest["invite"] = null
    if (input.invite !== undefined) {
      if (!this.members) throw new WebAuthError("unavailable")
      try {
        const { invite: record, member } = this.members.exchange(input.invite, `web:${input.ip}`)
        invite = { id: record.id, memberId: member.id, memberName: member.name, role: member.role, deviceLimit: record.deviceLimit }
      } catch (error) {
        if (error instanceof MemberError && error.code === "locked") throw new WebAuthError("locked", Math.max(1, this.members.lockedFor(`web:${input.ip}`)))
        if (error instanceof MemberError && error.code === "invite-limit") throw new WebAuthError("device-limit")
        if (error instanceof MemberError) throw new WebAuthError("invalid-invite")
        throw error
      }
    }
    const at = this.now()
    const id = randomBytes(16).toString("base64url")
    const secret = randomBytes(32).toString("base64url")
    const code = `${newCode(4)}-${newCode(4)}`
    const label = describeBrowser(input.userAgent)
    this.requests.set(id, {
      id,
      secretHash: sha256(secret),
      code,
      label,
      ip: input.ip,
      userAgent: input.userAgent ? printable(input.userAgent, 160) : null,
      createdAt: at,
      expiresAt: at + WEB_REQUEST_TTL_MS,
      status: "pending",
      invite,
      token: null,
      deviceId: null,
      collectBy: 0,
    })
    return { id, secret, code, expiresAt: at + WEB_REQUEST_TTL_MS, invite: invite ? { memberName: invite.memberName } : null }
  }

  /** The browser's poll. `approved` carries the token exactly once: the caller turns it into the cookie. */
  poll(id: string, secret: string, ip: string): { status: "pending" | "approved" | "denied" | "expired"; token?: string; deviceId?: string } {
    const wait = this.pollLimiter.hit(ip)
    if (wait > 0) throw new WebAuthError("limit", wait)
    const request = this.requests.get(id)
    if (!request || !equalHex(request.secretHash, sha256(secret))) return { status: "expired" }
    const at = this.now()
    if (request.status === "pending") {
      if (request.expiresAt <= at) {
        this.dropRequest(request)
        return { status: "expired" }
      }
      return { status: "pending" }
    }
    if (request.status === "denied") {
      this.requests.delete(id)
      return { status: "denied" }
    }
    if (request.status === "approved" && request.token && request.deviceId) {
      const token = request.token
      const deviceId = request.deviceId
      request.token = null
      request.status = "consumed"
      request.expiresAt = at
      return { status: "approved", token, deviceId }
    }
    return { status: "expired" }
  }

  /** Requests waiting for the owner, newest first. */
  listRequests(): PendingRequestView[] {
    this.sweep()
    return [...this.requests.values()]
      .filter((request) => request.status === "pending")
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((request) => ({
        id: request.id,
        code: request.code,
        label: request.label,
        ip: request.ip,
        userAgent: request.userAgent,
        createdAt: request.createdAt,
        expiresAt: request.expiresAt,
        invite: request.invite ? { memberName: request.invite.memberName, role: request.invite.role } : null,
      }))
  }

  approve(id: string, options: { role: WebRole; terminalEnabled: boolean }, actorDeviceId: string | null): { deviceId: string } {
    const request = this.requests.get(id)
    if (!request) throw new WebAuthError("unknown-request")
    if (request.status !== "pending" || request.expiresAt <= this.now()) throw new WebAuthError("not-pending")
    if (request.invite && !(this.members && this.members.deviceRoom(request.invite.memberId, request.invite.deviceLimit))) throw new WebAuthError("device-limit")
    const { deviceId, token } = this.admit({
      label: request.label,
      role: options.role,
      terminalEnabled: options.terminalEnabled,
      ip: request.ip,
      userAgent: request.userAgent,
      via: request.invite ? "web-invite" : "web-approval",
      ...(request.invite ? { memberId: request.invite.memberId } : {}),
      actorDeviceId,
    })
    if (request.invite && this.members) {
      try {
        this.members.completeInvite(request.invite.id, deviceId)
      } catch (error) {
        this.log(`[web] could not complete an invitation: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    request.status = "approved"
    request.token = token
    request.deviceId = deviceId
    request.collectBy = this.now() + WEB_REQUEST_TTL_MS
    return { deviceId }
  }

  deny(id: string): boolean {
    const request = this.requests.get(id)
    if (!request || request.status !== "pending") return false
    request.status = "denied"
    request.expiresAt = this.now()
    if (request.invite) this.members?.releaseInvite(request.invite.id)
    return true
  }

  // -- one-time codes ---------------------------------------------------------------------------------------

  createCode(options: { role: WebRole; terminalEnabled: boolean; ttlMinutes: number; createdBy: string | null }): { code: string; expiresAt: number } {
    this.sweep()
    const ttl = (WEB_CODE_TTL_OPTIONS_MIN as readonly number[]).includes(options.ttlMinutes) ? options.ttlMinutes : 10
    const code = `${newCode(5)}-${newCode(5)}`
    const expiresAt = this.now() + ttl * 60_000
    if (this.codes.size >= 50) throw new WebAuthError("limit", 60)
    this.codes.set(sha256(normalizeCode(code)), { role: options.role, terminalEnabled: options.terminalEnabled, expiresAt, createdBy: options.createdBy })
    return { code, expiresAt }
  }

  redeemCode(code: string, input: { ip: string; userAgent: string | null }): { deviceId: string; token: string } {
    const wait = this.codeFailures.retryAfter(input.ip)
    if (wait > 0) throw new WebAuthError("locked", wait)
    this.sweep()
    const key = sha256(normalizeCode(code))
    const entry = this.codes.get(key)
    if (!entry || entry.expiresAt <= this.now()) {
      this.codeFailures.hit(input.ip)
      throw new WebAuthError("invalid-code")
    }
    this.codes.delete(key)
    return this.admit({
      label: describeBrowser(input.userAgent),
      role: entry.role,
      terminalEnabled: entry.terminalEnabled,
      ip: input.ip,
      userAgent: input.userAgent ? printable(input.userAgent, 160) : null,
      via: "web-code",
      actorDeviceId: entry.createdBy,
    })
  }

  // -- owner's view -----------------------------------------------------------------------------------------

  listDevices(): WebDeviceView[] {
    const rows = this.sqlite.prepare("SELECT * FROM web_devices ORDER BY created_at DESC").all() as WebDeviceRow[]
    const views: WebDeviceView[] = []
    for (const row of rows) {
      const device = this.registry.get(row.device_id)
      if (!device) continue
      const member = device.memberId ? this.members?.get(device.memberId) ?? null : null
      views.push({
        deviceId: row.device_id,
        label: device.label,
        createdAt: row.created_at,
        lastSeenAt: row.last_seen_at,
        idleExpiresAt: row.last_seen_at + WEB_IDLE_MS,
        absoluteExpiresAt: row.created_at + WEB_ABSOLUTE_MS,
        terminalEnabled: row.terminal_enabled === 1,
        ip: row.ip,
        userAgent: row.user_agent,
        via: row.via,
        memberId: device.memberId ?? null,
        memberName: member?.name ?? null,
        memberRole: member?.role ?? null,
        role: device.role,
        revokedAt: device.revokedAt,
      })
    }
    return views
  }

  /** Open or close the terminal for one browser device; its open sockets restart under the new role. */
  setTerminal(deviceId: string, enabled: boolean, actorDeviceId: string | null): void {
    const row = this.webRow(deviceId)
    const device = this.registry.get(deviceId)
    if (!row || !device || device.revokedAt !== null) throw new WebAuthError("unknown-device")
    this.sqlite.prepare("UPDATE web_devices SET terminal_enabled = ? WHERE device_id = ?").run(enabled ? 1 : 0, deviceId)
    this.terminalFlags.set(deviceId, enabled)
    this.registry.recordAudit({ actorDeviceId, action: "role-changed", targetKind: "device", targetId: deviceId, detail: { webTerminal: enabled } })
    this.registry.notifyAccessChanged(deviceId)
  }
}

/** Loopback, link-local, RFC1918, unique-local: a proxy on this machine or its container network. */
export function isPrivateAddress(address: string): boolean {
  return (
    address === "::1" ||
    /^127\./.test(address) ||
    /^10\./.test(address) ||
    /^192\.168\./.test(address) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(address) ||
    /^169\.254\./.test(address) ||
    /^f[cd][0-9a-f]{2}:/i.test(address) ||
    /^fe80:/i.test(address)
  )
}
