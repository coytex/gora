/**
 * Who may talk to the bot. Default deny: a Telegram user without a `telegram_users` row gets a refusal and nothing
 * else. A user is paired with a one-time code the owner issues in Settings (8 characters, 10 minutes, single use, the
 * role chosen at issue time). Failed codes lock the user out (5 failures: 15 minutes) and, across all users, the
 * whole pairing (25 failures: 15 minutes), like src/server/pairing.ts does for phones.
 * Also here: the per-user and per-chat rate limits.
 */
import { createHash, randomInt, timingSafeEqual } from "node:crypto"
import { kv as defaultKv, type Kv } from "../db/kv"
import { checkTelegramAction, isTelegramRole, type TelegramAction, type TelegramRole } from "../../../shared/telegram"
import type { TelegramStore, TgUserRow } from "./store"

export const PAIRING_CODE_LENGTH = 8
export const PAIRING_TTL_MS = 10 * 60_000
export const PAIRING_MAX_FAILURES = 5
export const PAIRING_LOCKOUT_MS = 15 * 60_000
export const PAIRING_GLOBAL_MAX_FAILURES = 25
/** No 0/O/1/I: the code is typed by hand. */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
const KEY = "telegram.pairing"

export type RedeemResult =
  | { ok: true; user: TgUserRow }
  | { ok: false; reason: "invalid" | "expired" | "locked" | "none" }

interface StoredPairing { hash: string; role: TelegramRole; expiresAt: number }

const hashOf = (code: string) => createHash("sha256").update(code.trim().toUpperCase()).digest("hex")

export interface AuthOptions {
  now?: () => number
  kv?: Pick<Kv, "get" | "set" | "remove">
}

export class TelegramAuth {
  private readonly now: () => number
  private readonly kv: Pick<Kv, "get" | "set" | "remove">
  private readonly failures = new Map<string, { count: number; lockedUntil: number }>()
  private globalFailures = { count: 0, lockedUntil: 0 }

  constructor(private readonly store: TelegramStore, options: AuthOptions = {}) {
    this.now = options.now ?? Date.now
    this.kv = options.kv ?? defaultKv
  }

  /** Issue a code for `role`. A new code replaces the pending one; the plain code is returned once and never stored. */
  issuePairing(role: TelegramRole): { code: string; expiresAt: number; role: TelegramRole } {
    if (!isTelegramRole(role)) throw new Error("Unknown role")
    let code = ""
    for (let i = 0; i < PAIRING_CODE_LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)]
    const expiresAt = this.now() + PAIRING_TTL_MS
    this.kv.set(KEY, JSON.stringify({ hash: hashOf(code), role, expiresAt } satisfies StoredPairing))
    return { code, expiresAt, role }
  }

  pendingPairing(): { role: TelegramRole; expiresAt: number } | null {
    const pending = this.readPending()
    return pending && pending.expiresAt > this.now() ? { role: pending.role, expiresAt: pending.expiresAt } : null
  }

  private readPending(): StoredPairing | null {
    try {
      const parsed = JSON.parse(this.kv.get(KEY) ?? "null") as StoredPairing | null
      return parsed && typeof parsed.hash === "string" && isTelegramRole(parsed.role) ? parsed : null
    } catch { return null }
  }

  /** Redeem a code for this Telegram user. The code burns on success. */
  redeem(profile: { userId: string; displayName: string; username: string | null }, code: string): RedeemResult {
    const now = this.now()
    const mine = this.failures.get(profile.userId)
    if ((mine && mine.lockedUntil > now) || this.globalFailures.lockedUntil > now) return { ok: false, reason: "locked" }
    const pending = this.readPending()
    if (!pending) return this.fail(profile.userId, "none")
    if (pending.expiresAt <= now) { this.kv.remove(KEY); return this.fail(profile.userId, "expired") }
    const given = Buffer.from(hashOf(code), "hex")
    const wanted = Buffer.from(pending.hash, "hex")
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return this.fail(profile.userId, "invalid")
    this.kv.remove(KEY)
    this.failures.delete(profile.userId)
    return { ok: true, user: this.store.pairUser({ ...profile, role: pending.role, now }) }
  }

  private fail(userId: string, reason: "invalid" | "expired" | "none"): RedeemResult {
    const now = this.now()
    const mine = this.failures.get(userId) ?? { count: 0, lockedUntil: 0 }
    mine.count += 1
    if (mine.count >= PAIRING_MAX_FAILURES) { mine.lockedUntil = now + PAIRING_LOCKOUT_MS; mine.count = 0 }
    this.failures.set(userId, mine)
    this.globalFailures.count += 1
    if (this.globalFailures.count >= PAIRING_GLOBAL_MAX_FAILURES) { this.globalFailures = { count: 0, lockedUntil: now + PAIRING_LOCKOUT_MS } }
    return { ok: false, reason }
  }

  /** The paired user for a Telegram id, or null (default deny). */
  userFor(userId: string): TgUserRow | null {
    return this.store.getUser(userId)
  }

  can(user: TgUserRow | null, action: TelegramAction): boolean {
    return checkTelegramAction(user?.role, action)
  }
}

export interface RateDecision { ok: boolean; /** True once per window: tell the user, then stay quiet. */ notify: boolean }

/** A sliding window per key. `notify` is true for the first refusal of a window only. */
export class RateLimiter {
  private readonly hits = new Map<string, { times: number[]; notified: boolean }>()
  constructor(private readonly now: () => number = Date.now, private readonly windowMs = 60_000) {}

  take(key: string, limit: number): RateDecision {
    const now = this.now()
    const entry = this.hits.get(key) ?? { times: [], notified: false }
    entry.times = entry.times.filter((time) => now - time < this.windowMs)
    if (entry.times.length < limit) {
      entry.times.push(now)
      if (entry.times.length === 1) entry.notified = false
      this.hits.set(key, entry)
      return { ok: true, notify: false }
    }
    const notify = !entry.notified
    entry.notified = true
    this.hits.set(key, entry)
    if (this.hits.size > 5000) this.hits.clear()
    return { ok: false, notify }
  }
}

export const RATE_LIMITS = { userMessagesPerMinute: 10, userRunsPerMinute: 3, chatMessagesPerMinute: 20, userCallbacksPerMinute: 40, userInlinePerMinute: 30 } as const
