/**
 * Invite exchange (design §5): `POST /internal/invite/exchange {inviteCode, source}`.
 *
 * Like `/internal/pair/consume` it is loopback + shared secret only: the root enrolment helper (`gora-enroll`)
 * calls it with the code the invitee pasted and the SSH client address as `source`. The invite is validated against
 * its stored hash and swapped for the ordinary short, single-use pairing code plus a bootstrap code that belongs to
 * the invitation, so the device that redeems it becomes that member's. Codes are never logged. Every refusal reads
 * the same (`invite_invalid`) whatever was wrong, and failures are limited per source, never globally.
 */
import type { IncomingMessage, ServerResponse } from "node:http"
import type { BootstrapCodeIssuer } from "./bootstrap"
import { MemberError, type MemberStore } from "./members"
import { PAIR_SECRET_HEADER, remoteIsLocalOrPrivate, secretsEqual, type PairCodeIssuer } from "./pairing"

export const INVITE_EXCHANGE_PATH = "/internal/invite/exchange"
const MAX_BODY_BYTES = 8 * 1024

export interface InviteExchangeHandlerOptions {
  members: MemberStore
  issuer: Pick<BootstrapCodeIssuer, "issueInBand">
  pairCodes: Pick<PairCodeIssuer, "issue">
  serverInfo: () => { serverId: string }
  secret: string
  isLoopback?: (req: IncomingMessage) => boolean
  log?: (message: string) => void
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": String(Buffer.byteLength(payload)), "Cache-Control": "no-store", ...headers })
  res.end(payload)
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on("data", (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) { reject(new Error("too_large")); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")) } catch { reject(new Error("invalid_json")) } })
    req.on("error", () => reject(new Error("bad_request")))
  })
}

/** A source label the limiter can key on: the address the helper saw, bounded and stripped of control characters. */
const sourceKey = (value: unknown): string => (typeof value === "string" ? value.replace(/[^\x20-\x7e]/g, "").slice(0, 64).trim() : "") || "unknown"

export function createInviteExchangeHandler(options: InviteExchangeHandlerOptions) {
  const log = options.log ?? (() => {})
  const isLoopback = options.isLoopback ?? remoteIsLocalOrPrivate
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "method_not_allowed" })
    if (!options.secret) return sendJson(res, 503, { ok: false, error: "invites_not_configured" })
    if (!isLoopback(req)) return sendJson(res, 403, { ok: false, error: "forbidden" })
    const header = req.headers[PAIR_SECRET_HEADER]
    if (!secretsEqual(Array.isArray(header) ? (header[0] ?? "") : (header ?? ""), options.secret)) return sendJson(res, 401, { ok: false, error: "unauthorized" })
    let body: Record<string, unknown>
    try {
      const parsed = await readBody(req)
      if (!parsed || typeof parsed !== "object") throw new Error("invalid_body")
      body = parsed as Record<string, unknown>
    } catch {
      return sendJson(res, 400, { ok: false, error: "bad_request" })
    }
    try {
      const { invite, member } = options.members.exchange(body.inviteCode, sourceKey(body.source))
      const bootstrap = options.issuer.issueInBand({ memberId: member.id, inviteId: invite.id, deviceLimit: invite.deviceLimit })
      const pair = options.pairCodes.issue()
      log("[server] An invitation was exchanged for a pairing code")
      return sendJson(res, 200, {
        ok: true,
        serverId: options.serverInfo().serverId,
        memberName: member.name,
        bootstrapCode: bootstrap.code,
        pairCode: pair.code,
        expiresAt: Math.min(bootstrap.expiresAt, pair.expiresAt),
      })
    } catch (error) {
      if (error instanceof MemberError && error.code === "locked") {
        const retry = Math.max(1, options.members.lockedFor(sourceKey(body.source)))
        return sendJson(res, 429, { ok: false, error: "too_many_attempts", retryAfterSeconds: retry }, { "Retry-After": String(retry) })
      }
      if (error instanceof MemberError && error.code === "invite-limit") return sendJson(res, 409, { ok: false, error: "device_limit" })
      if (error instanceof MemberError) return sendJson(res, 401, { ok: false, error: "invite_invalid" })
      throw error
    }
  }
}
