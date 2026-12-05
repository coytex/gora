/**
 * One-time device bootstrap (server-runtime slice S7, plan §4.1).
 *
 * The server writes a one-time code to `${profile}/bootstrap-code` (mode
 * 0600, 10 minute TTL). The owner reads it over SSH and the desktop's main
 * process posts it back:
 *
 *   POST /bootstrap {code, deviceLabel, platform[, protocolVersion]}
 *     → 201 {deviceId, token, serverId, profileId, protocolVersion}
 *
 * The code is single use: redeeming it deletes the file and forgets the code.
 * A code is issued on start when no device exists yet, or on demand with
 * `--issue-bootstrap-code`. Failed attempts are rate limited and the code is
 * burnt after too many of them. Logs mention only the file path, never the
 * code, and the response is the only place the token ever appears.
 */
import type { IncomingMessage, ServerResponse } from "node:http"
import { randomBytes, timingSafeEqual } from "node:crypto"
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import type { DeviceRegistry } from "./auth"
import type { MemberStore } from "./members"

export const BOOTSTRAP_CODE_TTL_MS = 10 * 60_000
export const BOOTSTRAP_CODE_BYTES = 24
/** Failed redemptions tolerated per code before it is burnt and the endpoint locks. */
export const BOOTSTRAP_MAX_FAILURES = 5
export const BOOTSTRAP_LOCKOUT_MS = 5 * 60_000
export const BOOTSTRAP_MAX_BODY_BYTES = 16 * 1024

export type RedeemResult = "ok" | "invalid" | "none" | "locked"

export interface BootstrapCodeIssuerOptions {
  /** Where the code is written (default `${profile}/bootstrap-code`). */
  file: string
  ttlMs?: number
  now?: () => number
  log?: (message: string) => void
}

/** Who a bootstrap code was minted for: an invitation (the device then belongs to that member). */
export interface BootstrapContext {
  memberId: string
  inviteId: string
  deviceLimit: number
}

interface PendingCode {
  code: Buffer
  expiresAt: number
  context: BootstrapContext | null
}

/**
 * Owns the pending bootstrap code: issue (write file), redeem (single use),
 * expire (TTL) and the failure counter that locks the endpoint.
 */
export class BootstrapCodeIssuer {
  readonly file: string
  private readonly ttlMs: number
  private readonly now: () => number
  private readonly log: (message: string) => void
  private pending: PendingCode | null = null
  /**
   * Codes minted for an invitation. They live beside the single owner slot (file + `pending`), so an invite exchange never
   * invalidates an owner pairing code that is waiting, and an owner pairing never overwrites an invitee's code.
   */
  private readonly invited = new Map<string, PendingCode>()
  private redeemedContext: BootstrapContext | null = null
  private failures = 0
  private lockedUntil = 0
  private expiryTimer: ReturnType<typeof setTimeout> | null = null

  constructor(options: BootstrapCodeIssuerOptions) {
    this.file = options.file
    this.ttlMs = options.ttlMs ?? BOOTSTRAP_CODE_TTL_MS
    this.now = options.now ?? Date.now
    this.log = options.log ?? ((message) => console.log(message))
  }

  /** Write a fresh code (replacing any pending one). Returns where it was written. */
  issue(): { file: string; expiresAt: number } {
    const { expiresAt } = this.mint()
    return { file: this.file, expiresAt }
  }

  /**
   * Like issue(), but returns the code itself for in-band delivery (phone
   * pairing embeds it in the QR). The file is still written so POST /bootstrap
   * accepts it unchanged.
   */
  issueInBand(context?: BootstrapContext): { code: string; expiresAt: number } {
    if (context) return this.mintInvited(context)
    return this.mint(null)
  }

  private mintInvited(context: BootstrapContext): { code: string; expiresAt: number } {
    this.dropExpiredInvited()
    const code = randomBytes(BOOTSTRAP_CODE_BYTES).toString("base64url")
    const expiresAt = this.now() + this.ttlMs
    this.invited.set(code, { code: Buffer.from(code, "utf8"), expiresAt, context })
    this.log(`[server] Invitation pairing code issued (valid ${Math.round(this.ttlMs / 60_000)} min, single use)`)
    return { code, expiresAt }
  }

  private dropExpiredInvited(): void {
    const now = this.now()
    for (const [key, entry] of this.invited) if (entry.expiresAt <= now) this.invited.delete(key)
  }

  /**
   * The context of the code the last successful `redeem` consumed (null for an ordinary code), once: a second
   * call answers null. Read it right after `redeem` returned "ok".
   */
  takeContext(): BootstrapContext | null {
    const context = this.redeemedContext
    this.redeemedContext = null
    return context
  }

  private mint(context: BootstrapContext | null = null): { code: string; expiresAt: number } {
    const code = randomBytes(BOOTSTRAP_CODE_BYTES).toString("base64url")
    const expiresAt = this.now() + this.ttlMs
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    // Never leave a readable window: remove, then create with 0600.
    this.removeFile()
    writeFileSync(this.file, `${code}\n`, { mode: 0o600, flag: "wx" })
    this.pending = { code: Buffer.from(code, "utf8"), expiresAt, context }
    this.redeemedContext = null
    this.failures = 0
    this.lockedUntil = 0
    this.scheduleExpiry(expiresAt)
    this.log(
      `[server] Device bootstrap code written to ${this.file} ` +
        `(valid ${Math.round(this.ttlMs / 60_000)} min, single use)`,
    )
    return { code, expiresAt }
  }

  /** True while a code is pending and unexpired. */
  isPending(): boolean {
    this.expireIfDue()
    this.dropExpiredInvited()
    return this.pending !== null || this.invited.size > 0
  }

  /** Forget the pending code and delete the file (used code, shutdown, stale file). */
  clear(): void {
    this.pending = null
    this.removeFile()
    if (this.expiryTimer) {
      clearTimeout(this.expiryTimer)
      this.expiryTimer = null
    }
  }

  /** Milliseconds until the lockout ends (0 when not locked). */
  lockedFor(): number {
    return Math.max(0, this.lockedUntil - this.now())
  }

  /**
   * Single-use redemption. "ok" consumes the code; "invalid" counts a failure
   * (burning the code and locking the endpoint after BOOTSTRAP_MAX_FAILURES);
   * "none" means nothing is pending (never issued, used or expired); "locked"
   * means the caller must wait.
   */
  redeem(candidate: unknown): RedeemResult {
    if (this.lockedFor() > 0) return "locked"
    this.expireIfDue()
    this.dropExpiredInvited()
    if (!this.pending && this.invited.size === 0) return "none"
    const presented = typeof candidate === "string" ? Buffer.from(candidate.trim(), "utf8") : Buffer.alloc(0)
    for (const [key, entry] of this.invited) {
      if (presented.length === entry.code.length && presented.length > 0 && timingSafeEqual(presented, entry.code)) {
        this.invited.delete(key)
        this.redeemedContext = entry.context
        this.failures = 0
        return "ok"
      }
    }
    if (!this.pending) return this.countFailure()
    const expected = this.pending.code
    const matches = presented.length === expected.length && presented.length > 0 && timingSafeEqual(presented, expected)
    if (matches) {
      this.redeemedContext = this.pending.context
      this.clear()
      this.failures = 0
      return "ok"
    }
    return this.countFailure()
  }

  private countFailure(): RedeemResult {
    this.failures += 1
    if (this.failures >= BOOTSTRAP_MAX_FAILURES) {
      this.clear()
      this.invited.clear()
      this.failures = 0
      this.lockedUntil = this.now() + BOOTSTRAP_LOCKOUT_MS
      this.log(
        `[server] Device bootstrap locked for ${Math.round(BOOTSTRAP_LOCKOUT_MS / 60_000)} min ` +
          `after ${BOOTSTRAP_MAX_FAILURES} failed attempts; the pending code was discarded`,
      )
    }
    return "invalid"
  }

  private expireIfDue(): void {
    if (this.pending && this.pending.expiresAt <= this.now()) {
      this.clear()
      this.log(`[server] Device bootstrap code expired; removed ${this.file}`)
    }
  }

  private scheduleExpiry(expiresAt: number): void {
    if (this.expiryTimer) clearTimeout(this.expiryTimer)
    const delay = Math.max(0, expiresAt - this.now())
    this.expiryTimer = setTimeout(() => {
      this.expiryTimer = null
      this.expireIfDue()
    }, delay)
    this.expiryTimer.unref?.()
  }

  private removeFile(): void {
    try {
      if (existsSync(this.file)) unlinkSync(this.file)
    } catch (error) {
      console.error(`[server] Failed to remove ${this.file}:`, error)
    }
  }
}

export interface BootstrapHandlerOptions {
  issuer: BootstrapCodeIssuer
  registry: DeviceRegistry
  /** With a store, a code minted for an invitation links the new device to the invited member. */
  members?: MemberStore
  serverInfo: () => { serverId: string; profileId: string; protocolVersion: number }
  log?: (message: string) => void
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(payload)),
    "Cache-Control": "no-store",
    ...headers,
  })
  res.end(payload)
}

function readJsonBody(req: IncomingMessage, limit: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) {
        reject(new BodyError(413, "payload_too_large"))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8")
        resolve(text.length === 0 ? {} : JSON.parse(text))
      } catch {
        reject(new BodyError(400, "invalid_json"))
      }
    })
    req.on("error", () => reject(new BodyError(400, "bad_request")))
  })
}

class BodyError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code)
  }
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null
  const text = value.trim()
  if (text.length === 0 || text.length > max) return null
  return text
}

/** `POST /bootstrap` request handler. */
export function createBootstrapHandler(options: BootstrapHandlerOptions) {
  const log = options.log ?? ((message: string) => console.log(message))
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST" })
      return
    }
    let body: unknown
    try {
      body = await readJsonBody(req, BOOTSTRAP_MAX_BODY_BYTES)
    } catch (error) {
      const status = error instanceof BodyError ? error.status : 400
      const code = error instanceof BodyError ? error.code : "bad_request"
      sendJson(res, status, { error: code })
      return
    }
    if (!body || typeof body !== "object") {
      sendJson(res, 400, { error: "invalid_body" })
      return
    }
    const input = body as Record<string, unknown>
    const info = options.serverInfo()
    if (input.protocolVersion !== undefined && input.protocolVersion !== info.protocolVersion) {
      sendJson(res, 426, {
        error: "protocol_version_mismatch",
        expected: info.protocolVersion,
        received: input.protocolVersion,
      })
      return
    }
    const deviceLabel = cleanText(input.deviceLabel, 120)
    const platform = cleanText(input.platform, 40)
    if (!deviceLabel || !platform || typeof input.code !== "string") {
      sendJson(res, 400, { error: "invalid_body", required: ["code", "deviceLabel", "platform"] })
      return
    }

    const outcome = options.issuer.redeem(input.code)
    switch (outcome) {
      case "locked": {
        const retryAfter = Math.max(1, Math.ceil(options.issuer.lockedFor() / 1000))
        sendJson(res, 429, { error: "too_many_attempts", retryAfterSeconds: retryAfter }, { "Retry-After": String(retryAfter) })
        return
      }
      case "none":
        sendJson(res, 409, { error: "no_bootstrap_code", hint: "restart the server with --issue-bootstrap-code" })
        return
      case "invalid":
        sendJson(res, 401, { error: "invalid_bootstrap_code" })
        return
      case "ok":
        break
    }

    // A code minted for an invitation: the device belongs to the invited member, with no restriction of its own
    // (the member's role decides). Any other code is the owner pairing a device, as before.
    const joined = options.issuer.takeContext()
    if (joined && !(options.members && options.members.deviceRoom(joined.memberId, joined.deviceLimit))) {
      sendJson(res, 409, { error: "invite_unavailable" })
      return
    }
    const { device, token } = options.registry.create({ label: deviceLabel, platform, ...(joined ? { memberId: joined.memberId } : {}) })
    if (joined && options.members) {
      try { options.members.completeInvite(joined.inviteId, device.id) } catch (error) {
        log(`[server] Could not complete an invitation: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    try {
      options.registry.recordAudit({ actorDeviceId: null, action: "paired", targetKind: "device", targetId: device.id, detail: { label: device.label, platform: device.platform, role: device.role, memberId: device.memberId } })
    } catch (error) {
      log(`[server] Could not record the pairing in the audit list: ${error instanceof Error ? error.message : String(error)}`)
    }
    log(`[server] Device ${device.id} ("${device.label}", ${device.platform}) bootstrapped`)
    sendJson(res, 201, {
      deviceId: device.id,
      token,
      serverId: info.serverId,
      profileId: info.profileId,
      protocolVersion: info.protocolVersion,
    })
  }
}
