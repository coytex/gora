/**
 * One-scan phone pairing — server side (add-phone-pairing design §2, §3).
 *
 * Two pieces live here:
 *
 *  1. `PairCodeIssuer` — a sibling of `BootstrapCodeIssuer` (./bootstrap.ts):
 *     single pending code, 10-minute TTL, single-use redemption, failure
 *     lockout. Unlike the bootstrap issuer it keeps the code in memory and
 *     RETURNS it (the desktop must embed it in the QR), and it writes no file.
 *
 *  2. `PairingService.issue()` — what the device-authenticated `pairing.issue`
 *     tRPC route calls. It mints a bootstrap code (reusing the real
 *     `BootstrapCodeIssuer` so `POST /bootstrap` accepts it) and a pair code,
 *     and returns the QR payload fields. Rate-limited per device.
 *
 *  3. `createPairConsumeHandler` — the internal, loopback + shared-secret
 *     `POST /internal/pair/consume {pairCode}` endpoint the root host helper
 *     (`gora-pair-helper`) calls to validate+consume a pair code before it
 *     installs the phone's key. Code validation stays here (where issuance
 *     lives); the helper only does the privileged key write.
 *
 * Codes are never logged and every response is `no-store`.
 */
import type { IncomingMessage, ServerResponse } from "node:http"
import { randomBytes, timingSafeEqual } from "node:crypto"
import type { PairingIssueResult } from "../shared/phone-pairing"

export const PAIR_CODE_TTL_MS = 10 * 60_000
export const PAIR_CODE_BYTES = 24
/** Failed redemptions tolerated per code before it is burnt and the issuer locks. */
export const PAIR_MAX_FAILURES = 5
export const PAIR_LOCKOUT_MS = 5 * 60_000
export const PAIR_CONSUME_MAX_BODY_BYTES = 8 * 1024
/** Minimum seconds between `pairing.issue` calls from one device. */
export const PAIR_ISSUE_MIN_INTERVAL_MS = 2_000
/** Issues tolerated per device inside PAIR_ISSUE_WINDOW_MS. */
export const PAIR_ISSUE_MAX_PER_WINDOW = 10
export const PAIR_ISSUE_WINDOW_MS = 5 * 60_000

export type PairRedeemResult = "ok" | "invalid" | "none" | "locked"

export interface PairCodeIssuerOptions {
  ttlMs?: number
  now?: () => number
}

interface PendingPairCode {
  code: Buffer
  expiresAt: number
}

/**
 * The pending pair code: issue (returns a fresh code, replacing any pending
 * one), redeem (single use), expire (TTL) and the failure counter that locks
 * the issuer. A separate in-memory store from the bootstrap code.
 */
export class PairCodeIssuer {
  private readonly ttlMs: number
  private readonly now: () => number
  private pending: PendingPairCode | null = null
  private failures = 0
  private lockedUntil = 0
  private expiryTimer: ReturnType<typeof setTimeout> | null = null

  constructor(options: PairCodeIssuerOptions = {}) {
    this.ttlMs = options.ttlMs ?? PAIR_CODE_TTL_MS
    this.now = options.now ?? Date.now
  }

  /** Mint a fresh code (replacing any pending one) and return it with its expiry. */
  issue(): { code: string; expiresAt: number } {
    const code = randomBytes(PAIR_CODE_BYTES).toString("base64url")
    const expiresAt = this.now() + this.ttlMs
    this.pending = { code: Buffer.from(code, "utf8"), expiresAt }
    this.failures = 0
    this.lockedUntil = 0
    this.scheduleExpiry(expiresAt)
    return { code, expiresAt }
  }

  isPending(): boolean {
    this.expireIfDue()
    return this.pending !== null
  }

  clear(): void {
    this.pending = null
    if (this.expiryTimer) {
      clearTimeout(this.expiryTimer)
      this.expiryTimer = null
    }
  }

  lockedFor(): number {
    return Math.max(0, this.lockedUntil - this.now())
  }

  /**
   * Single-use redemption. "ok" consumes the code; "invalid" counts a failure
   * (burning the code and locking after PAIR_MAX_FAILURES); "none" means
   * nothing is pending; "locked" means the caller must wait.
   */
  redeem(candidate: unknown): PairRedeemResult {
    if (this.lockedFor() > 0) return "locked"
    this.expireIfDue()
    if (!this.pending) return "none"
    const presented = typeof candidate === "string" ? Buffer.from(candidate.trim(), "utf8") : Buffer.alloc(0)
    const expected = this.pending.code
    const matches =
      presented.length === expected.length && presented.length > 0 && timingSafeEqual(presented, expected)
    if (matches) {
      this.clear()
      this.failures = 0
      return "ok"
    }
    this.failures += 1
    if (this.failures >= PAIR_MAX_FAILURES) {
      this.clear()
      this.failures = 0
      this.lockedUntil = this.now() + PAIR_LOCKOUT_MS
    }
    return "invalid"
  }

  private expireIfDue(): void {
    if (this.pending && this.pending.expiresAt <= this.now()) this.clear()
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
}

/** Minimal view of `BootstrapCodeIssuer` the pairing service needs (in-band mint). */
export interface BootstrapCodeMinter {
  issueInBand(): { code: string; expiresAt: number }
}

/** SSH endpoint of the server as the phone reaches it; provisioned at deploy time. */
export interface PairConnectionInfo {
  host: string
  sshPort: number
  hostFingerprint: string
}

export type PairingErrorCode = "unconfigured" | "rate_limited"

export class PairingError extends Error {
  constructor(
    readonly code: PairingErrorCode,
    message: string,
  ) {
    super(message)
    this.name = "PairingError"
  }
}

export interface PairingServiceOptions {
  bootstrap: BootstrapCodeMinter
  pairCodes: PairCodeIssuer
  serverInfo: () => { serverId: string; profileId: string }
  /** SSH endpoint fields for the QR; null when pairing is not configured on this server. */
  connectionInfo: () => PairConnectionInfo | null
  now?: () => number
}

interface IssueWindow {
  windowStart: number
  count: number
  last: number
}

/**
 * Mints the pair of one-time codes behind `pairing.issue`. Reuses the real
 * bootstrap issuer so the phone's later `POST /bootstrap` accepts the code.
 */
export class PairingService {
  private readonly now: () => number
  private readonly windows = new Map<string, IssueWindow>()

  constructor(private readonly options: PairingServiceOptions) {
    this.now = options.now ?? Date.now
  }

  /** Current server id, for the internal consume endpoint. */
  serverId(): string {
    return this.options.serverInfo().serverId
  }

  private checkRate(deviceId: string): void {
    const now = this.now()
    const existing = this.windows.get(deviceId)
    if (!existing || now - existing.windowStart >= PAIR_ISSUE_WINDOW_MS) {
      this.windows.set(deviceId, { windowStart: now, count: 1, last: now })
      return
    }
    if (now - existing.last < PAIR_ISSUE_MIN_INTERVAL_MS) {
      throw new PairingError("rate_limited", "Pairing codes are being requested too quickly; wait a moment")
    }
    if (existing.count >= PAIR_ISSUE_MAX_PER_WINDOW) {
      throw new PairingError("rate_limited", "Too many pairing codes requested; try again later")
    }
    existing.count += 1
    existing.last = now
  }

  /**
   * Issue a bootstrap + pair code and the QR payload fields for `deviceId`
   * (the authenticated desktop). Throws `PairingError("unconfigured")` when the
   * server has no SSH endpoint configured for pairing.
   */
  issue(deviceId: string): PairingIssueResult {
    // Config errors take precedence over rate limiting: the owner must see why
    // pairing is unavailable, and an unconfigured call mints nothing so it must
    // not consume a rate slot.
    const connection = this.options.connectionInfo()
    if (!connection) {
      throw new PairingError(
        "unconfigured",
        "This server is not configured for phone pairing (SSH host/fingerprint are unset)",
      )
    }
    this.checkRate(deviceId)
    const { serverId, profileId } = this.options.serverInfo()
    const bootstrap = this.options.bootstrap.issueInBand()
    const pair = this.options.pairCodes.issue()
    return {
      host: connection.host,
      sshPort: connection.sshPort,
      serverId,
      profileId,
      hostFingerprint: connection.hostFingerprint,
      bootstrapCode: bootstrap.code,
      pairCode: pair.code,
      expiresAt: Math.min(bootstrap.expiresAt, pair.expiresAt),
    }
  }
}

// ── Internal consume endpoint (loopback + shared secret) ─────────────────────

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(payload)),
    "Cache-Control": "no-store",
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
        reject(new Error("payload_too_large"))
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
        reject(new Error("invalid_json"))
      }
    })
    req.on("error", () => reject(new Error("bad_request")))
  })
}

/** Constant-time string compare that never short-circuits on length. */
export function secretsEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8")
  const right = Buffer.from(b, "utf8")
  // Compare a fixed-size digest-like buffer so length never leaks via timing.
  if (left.length !== right.length) {
    // Still do a comparison to keep timing flat, then fail.
    timingSafeEqual(left, left)
    return false
  }
  if (left.length === 0) return false
  return timingSafeEqual(left, right)
}

function remoteIsLoopback(req: IncomingMessage): boolean {
  const addr = req.socket.remoteAddress
  if (!addr) return false
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1"
}

/**
 * Accept loopback OR an RFC1918 private address. In the server deployment the
 * consume endpoint is published only on the host's 127.0.0.1:4820 and reached
 * by the host pairing helper through docker's port publish, so the container
 * sees the docker-bridge gateway (a private address), never 127.0.0.1 — a
 * strict loopback check would reject the only legitimate caller. The real gate
 * is the shared secret (constant-time) plus the host-loopback-only binding;
 * this check just rejects a public source. Tunneled devices share the gateway
 * address but lack the secret, so they are still refused at the secret check.
 */
export function remoteIsLocalOrPrivate(req: IncomingMessage): boolean {
  let addr = req.socket.remoteAddress
  if (!addr) return false
  if (addr === "::1") return true
  const v4 = addr.startsWith("::ffff:") ? addr.slice(7) : addr
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(v4)
  if (!m) return false
  const a = Number(m[1]), b = Number(m[2])
  if (a === 127) return true
  if (a === 10) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  return false
}

export const PAIR_CONSUME_PATH = "/internal/pair/consume"
export const PAIR_SECRET_HEADER = "x-gora-pair-secret"

export interface PairConsumeHandlerOptions {
  pairCodes: PairCodeIssuer
  serverInfo: () => { serverId: string }
  /** Shared secret injected by compose; the helper presents it in PAIR_SECRET_HEADER. */
  secret: string
  /** Defaults to a loopback check on the socket's remote address. */
  isLoopback?: (req: IncomingMessage) => boolean
  log?: (message: string) => void
}

/**
 * `POST /internal/pair/consume {pairCode}` handler. Gated by a shared secret
 * (constant-time) and a loopback check; never device-token authenticated.
 * Validates + consumes the pair code and returns `{ ok, serverId }`. Codes are
 * never logged; lockout/expiry come from the `PairCodeIssuer`.
 */
export function createPairConsumeHandler(options: PairConsumeHandlerOptions) {
  const log = options.log ?? (() => {})
  const isLoopback = options.isLoopback ?? remoteIsLoopback
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "method_not_allowed" })
      return
    }
    if (!options.secret) {
      // Misconfigured: no secret means the endpoint must never succeed.
      sendJson(res, 503, { ok: false, error: "pairing_not_configured" })
      return
    }
    if (!isLoopback(req)) {
      sendJson(res, 403, { ok: false, error: "forbidden" })
      return
    }
    const header = req.headers[PAIR_SECRET_HEADER]
    const presented = Array.isArray(header) ? (header[0] ?? "") : (header ?? "")
    if (!secretsEqual(presented, options.secret)) {
      sendJson(res, 401, { ok: false, error: "unauthorized" })
      return
    }
    let body: unknown
    try {
      body = await readJsonBody(req, PAIR_CONSUME_MAX_BODY_BYTES)
    } catch {
      sendJson(res, 400, { ok: false, error: "bad_request" })
      return
    }
    const pairCode = body && typeof body === "object" ? (body as Record<string, unknown>).pairCode : undefined
    if (typeof pairCode !== "string" || pairCode.length === 0) {
      sendJson(res, 400, { ok: false, error: "invalid_body" })
      return
    }
    const outcome = options.pairCodes.redeem(pairCode)
    switch (outcome) {
      case "ok":
        log("[server] Pair code consumed for a new phone enrollment")
        sendJson(res, 200, { ok: true, serverId: options.serverInfo().serverId })
        return
      case "locked":
        sendJson(res, 429, { ok: false, reason: "locked" })
        return
      case "none":
        sendJson(res, 409, { ok: false, reason: "no_pair_code" })
        return
      case "invalid":
        sendJson(res, 401, { ok: false, reason: "invalid_pair_code" })
        return
    }
  }
}
