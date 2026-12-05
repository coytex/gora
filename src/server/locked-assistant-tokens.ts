/**
 * Locked-assistant tokens: one per phone, for assistant turns over the lock
 * screen (`deviceContext.locked: true`).
 *
 * The phone's device token (`./auth.ts`) sits behind a user-authentication
 * bound Keystore key and is unusable while the phone is locked. This second
 * credential can be stored without that binding because it reaches almost
 * nothing: the `assistant:locked` procedure list (`src/shared/agent-scopes.ts`),
 * confined to ONE hub sub-chat (the phone's «Экран блокировки»), and
 * `runs.start` only accepts locked turns with it (the engines then attach only
 * the lock-screen tools, `src/main/lib/life/locked-turn.ts`).
 *
 * Issued by the paired device itself (`runtime.lockedAssistant.issue`, which
 * also rotates: the device's earlier tokens are revoked), revoked with
 * `runtime.lockedAssistant.revoke`, and dead as soon as its device is revoked
 * (checked on every authentication, and the server revokes it eagerly too).
 * Only `sha256(token)` is stored; the token is returned exactly once.
 */
import type Database from "better-sqlite3"
import { randomBytes } from "node:crypto"
import { createId } from "../main/lib/db/utils"
import { LOCKED_ASSISTANT_SCOPE } from "../shared/agent-scopes"
import { digestsEqual, hashToken, LAST_SEEN_WRITE_INTERVAL_MS } from "./auth"

export const LOCKED_ASSISTANT_TOKEN_PREFIX = "gla_"
const TOKEN_BYTES = 32

export interface LockedAssistantTokenRecord {
  id: string
  deviceId: string
  /** The only sub-chat the token may run, read and stream. */
  subChatId: string
  createdAt: number
  lastSeenAt: number | null
  revokedAt: number | null
}

interface Row {
  id: string
  device_id: string
  sub_chat_id: string
  token_hash: string
  created_at: number
  last_seen_at: number | null
  revoked_at: number | null
}

// The `api_locked_assistant_tokens` table is created by migration 0054 (server-local like `api_agent_tokens`: never synced).

export function isLockedAssistantToken(token: string): boolean {
  return token.startsWith(LOCKED_ASSISTANT_TOKEN_PREFIX)
}

const toRecord = (row: Row): LockedAssistantTokenRecord => ({
  id: row.id,
  deviceId: row.device_id,
  subChatId: row.sub_chat_id,
  createdAt: row.created_at,
  lastSeenAt: row.last_seen_at,
  revokedAt: row.revoked_at,
})

export class LockedAssistantTokenRegistry {
  private readonly sqlite: Database.Database
  private readonly now: () => number
  private readonly revokedListeners = new Set<(tokenId: string) => void>()
  private readonly lastSeenWrites = new Map<string, number>()

  constructor(options: { sqlite: Database.Database; now?: () => number }) {
    this.sqlite = options.sqlite
    this.now = options.now ?? Date.now
  }

  /** Issue (or rotate) the device's token; earlier live tokens of the device are revoked. */
  issue(input: { deviceId: string; subChatId: string }): { token: string; record: LockedAssistantTokenRecord } {
    this.revokeForDevice(input.deviceId)
    const token = LOCKED_ASSISTANT_TOKEN_PREFIX + randomBytes(TOKEN_BYTES).toString("base64url")
    const row: Row = {
      id: createId(),
      device_id: input.deviceId,
      sub_chat_id: input.subChatId,
      token_hash: hashToken(token),
      created_at: this.now(),
      last_seen_at: null,
      revoked_at: null,
    }
    this.sqlite
      .prepare(
        "INSERT INTO api_locked_assistant_tokens (id, device_id, sub_chat_id, token_hash, created_at, last_seen_at, revoked_at) " +
          "VALUES (@id, @device_id, @sub_chat_id, @token_hash, @created_at, @last_seen_at, @revoked_at)",
      )
      .run(row)
    return { token, record: toRecord(row) }
  }

  /**
   * The live record of a presented token, or null (unknown, revoked, or its
   * device is revoked or gone). Every stored digest is compared in constant time.
   */
  authenticate(token: string): (LockedAssistantTokenRecord & { scopes: readonly string[] }) | null {
    if (typeof token !== "string" || !isLockedAssistantToken(token) || token.length > 512) return null
    const presented = hashToken(token)
    const rows = this.sqlite.prepare("SELECT * FROM api_locked_assistant_tokens ORDER BY created_at").all() as Row[]
    let match: Row | null = null
    for (const row of rows) {
      if (digestsEqual(row.token_hash, presented) && match === null) match = row
    }
    if (!match || match.revoked_at !== null) return null
    const device = this.sqlite.prepare("SELECT revoked_at FROM api_devices WHERE id = ?").get(match.device_id) as
      | { revoked_at: number | null }
      | undefined
    if (!device || device.revoked_at !== null) return null
    this.touch(match.id)
    return { ...toRecord(match), scopes: [LOCKED_ASSISTANT_SCOPE] }
  }

  private touch(tokenId: string): void {
    const now = this.now()
    const last = this.lastSeenWrites.get(tokenId)
    if (last !== undefined && now - last < LAST_SEEN_WRITE_INTERVAL_MS) return
    this.lastSeenWrites.set(tokenId, now)
    this.sqlite.prepare("UPDATE api_locked_assistant_tokens SET last_seen_at = ? WHERE id = ?").run(now, tokenId)
  }

  /** The device's live token record (never the token), or null. */
  activeForDevice(deviceId: string): LockedAssistantTokenRecord | null {
    const row = this.sqlite
      .prepare("SELECT * FROM api_locked_assistant_tokens WHERE device_id = ? AND revoked_at IS NULL ORDER BY created_at DESC")
      .get(deviceId) as Row | undefined
    return row ? toRecord(row) : null
  }

  /** Every live token record (never the tokens), newest first. */
  listActive(): LockedAssistantTokenRecord[] {
    const rows = this.sqlite
      .prepare("SELECT * FROM api_locked_assistant_tokens WHERE revoked_at IS NULL ORDER BY created_at DESC")
      .all() as Row[]
    return rows.map(toRecord)
  }

  /** Revoke every live token of a device; returns how many. Live WS connections are closed by the transport. */
  revokeForDevice(deviceId: string): number {
    const ids = (
      this.sqlite
        .prepare("SELECT id FROM api_locked_assistant_tokens WHERE device_id = ? AND revoked_at IS NULL")
        .all(deviceId) as Array<{ id: string }>
    ).map((row) => row.id)
    if (ids.length === 0) return 0
    const now = this.now()
    const update = this.sqlite.prepare("UPDATE api_locked_assistant_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
    for (const id of ids) {
      update.run(now, id)
      this.lastSeenWrites.delete(id)
    }
    for (const id of ids) {
      for (const listener of [...this.revokedListeners]) {
        try {
          listener(id)
        } catch (error) {
          console.error("[server] Locked-assistant token revocation listener failed:", error)
        }
      }
    }
    return ids.length
  }

  onRevoked(listener: (tokenId: string) => void): () => void {
    this.revokedListeners.add(listener)
    return () => {
      this.revokedListeners.delete(listener)
    }
  }
}
