/**
 * Rows of the Telegram Business feature. Server-local, created on first use (`CREATE TABLE IF NOT EXISTS`, so the
 * feature needs no numbered migration): connections with their settings, one row per customer chat, the recent
 * messages of each customer chat (kept only for the retention period, deleted with the connection) and the drafts
 * waiting for the owner's approval. Message bodies are never logged anywhere else.
 */
import { getSqlite } from "../../db"
import type { KvSqlite } from "../../db/kv"
import type { BizMessage, BizRole } from "../../business/core/types"
import { DEFAULT_BUSINESS_SETTINGS, normalizeSettings, type BusinessSettings } from "./settings"

type Raw = Record<string, unknown>
const text = (value: unknown): string | null => (value == null ? null : String(value))
const num = (value: unknown): number | null => (value == null ? null : Number(value))
const changed = (result: unknown): number => Number((result as { changes?: number }).changes ?? 0)

export interface BizConnection {
  /** A small number for buttons (callback data is limited to 64 bytes; the connection id can be long). */
  ref: number
  id: string
  ownerUserId: string
  /** The owner's private chat with the bot: where cards and drafts go. */
  userChatId: string
  /** Telegram says the connection is active. */
  tgEnabled: boolean
  /** Rights Telegram granted (the keys of BusinessBotRights that are true). */
  rights: string[]
  canReply: boolean
  canRead: boolean
  connectedAt: number
  updatedAt: number
  disconnectedAt: number | null
  settings: BusinessSettings
}

export interface BizChat {
  ref: number
  connectionId: string
  chatId: string
  customerName: string
  customerUsername: string | null
  blocked: boolean
  pausedUntil: number | null
  lastOwnerAt: number | null
  lastCustomerAt: number | null
  lastLeadAt: number | null
  leadHash: string | null
  handoverAt: number | null
  createdAt: number
}

export type { BizMessage, BizRole }

export type DraftStatus = "pending" | "sent" | "rejected"
export interface BizDraft { id: number; connectionId: string; chatId: string; replyTo: number | null; text: string; status: DraftStatus; createdAt: number; ownerMessageId: number | null }

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS tgbiz_connections (id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, user_chat_id TEXT NOT NULL, tg_enabled INTEGER NOT NULL, rights TEXT NOT NULL, connected_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, disconnected_at INTEGER, settings TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS tgbiz_chats (ref INTEGER PRIMARY KEY AUTOINCREMENT, connection_id TEXT NOT NULL, chat_id TEXT NOT NULL, customer_name TEXT NOT NULL DEFAULT '', customer_username TEXT, blocked INTEGER NOT NULL DEFAULT 0, paused_until INTEGER, last_owner_at INTEGER, last_customer_at INTEGER, last_lead_at INTEGER, lead_hash TEXT, handover_at INTEGER, created_at INTEGER NOT NULL, UNIQUE (connection_id, chat_id))",
  "CREATE TABLE IF NOT EXISTS tgbiz_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, connection_id TEXT NOT NULL, chat_id TEXT NOT NULL, message_id INTEGER NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, ts INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS tgbiz_messages_chat ON tgbiz_messages (connection_id, chat_id, ts)",
  "CREATE TABLE IF NOT EXISTS tgbiz_drafts (id INTEGER PRIMARY KEY AUTOINCREMENT, connection_id TEXT NOT NULL, chat_id TEXT NOT NULL, reply_to INTEGER, text TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, owner_message_id INTEGER)",
]
const prepared = new WeakSet<object>()

const toConnection = (row: Raw): BizConnection => {
  let rights: string[] = []
  try { const parsed = JSON.parse(String(row.rights)) as unknown; if (Array.isArray(parsed)) rights = parsed.filter((item): item is string => typeof item === "string") } catch { /* damaged: no rights */ }
  let settings: unknown = null
  try { settings = JSON.parse(String(row.settings)) } catch { /* damaged: defaults */ }
  return {
    ref: Number(row.ref), id: String(row.id), ownerUserId: String(row.owner_user_id), userChatId: String(row.user_chat_id), tgEnabled: Number(row.tg_enabled) === 1, rights,
    canReply: rights.includes("can_reply"), canRead: rights.includes("can_read_messages"), connectedAt: Number(row.connected_at), updatedAt: Number(row.updated_at),
    disconnectedAt: num(row.disconnected_at), settings: normalizeSettings(settings),
  }
}
const toChat = (row: Raw): BizChat => ({
  ref: Number(row.ref), connectionId: String(row.connection_id), chatId: String(row.chat_id), customerName: String(row.customer_name ?? ""), customerUsername: text(row.customer_username),
  blocked: Number(row.blocked) === 1, pausedUntil: num(row.paused_until), lastOwnerAt: num(row.last_owner_at), lastCustomerAt: num(row.last_customer_at), lastLeadAt: num(row.last_lead_at),
  leadHash: text(row.lead_hash), handoverAt: num(row.handover_at), createdAt: Number(row.created_at),
})
const toDraft = (row: Raw): BizDraft => ({
  id: Number(row.id), connectionId: String(row.connection_id), chatId: String(row.chat_id), replyTo: num(row.reply_to), text: String(row.text),
  status: row.status === "sent" ? "sent" : row.status === "rejected" ? "rejected" : "pending", createdAt: Number(row.created_at), ownerMessageId: num(row.owner_message_id),
})

export class BusinessStore {
  constructor(private readonly handle?: KvSqlite) {}
  private get db(): KvSqlite {
    const db = this.handle ?? getSqlite()
    if (!prepared.has(db)) {
      for (const statement of SCHEMA) db.prepare(statement).run()
      prepared.add(db)
    }
    return db
  }

  // ── connections ─────────────────────────────────────────────────────────

  getConnection(id: string): BizConnection | null {
    const row = this.db.prepare("SELECT rowid AS ref, * FROM tgbiz_connections WHERE id = ?").get(id) as Raw | undefined
    return row ? toConnection(row) : null
  }

  getConnectionByRef(ref: number): BizConnection | null {
    const row = this.db.prepare("SELECT rowid AS ref, * FROM tgbiz_connections WHERE rowid = ?").get(ref) as Raw | undefined
    return row ? toConnection(row) : null
  }

  listConnections(): BizConnection[] {
    return (this.db.prepare("SELECT rowid AS ref, * FROM tgbiz_connections ORDER BY connected_at").all() as Raw[]).map(toConnection)
  }

  /** A connection Telegram reported: new (default settings, agent off) or an update of rights and state (settings stay). */
  upsertConnection(input: { id: string; ownerUserId: string; userChatId: string; tgEnabled: boolean; rights: string[]; now: number }): { connection: BizConnection; created: boolean } {
    const existing = this.getConnection(input.id)
    if (existing) {
      this.db.prepare("UPDATE tgbiz_connections SET tg_enabled = ?, rights = ?, user_chat_id = ?, updated_at = ?, disconnected_at = CASE WHEN ? = 1 THEN NULL ELSE COALESCE(disconnected_at, ?) END WHERE id = ?")
        .run(input.tgEnabled ? 1 : 0, JSON.stringify(input.rights), input.userChatId, input.now, input.tgEnabled ? 1 : 0, input.now, input.id)
      return { connection: this.getConnection(input.id)!, created: false }
    }
    this.db.prepare("INSERT INTO tgbiz_connections (id, owner_user_id, user_chat_id, tg_enabled, rights, connected_at, updated_at, disconnected_at, settings) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)")
      .run(input.id, input.ownerUserId, input.userChatId, input.tgEnabled ? 1 : 0, JSON.stringify(input.rights), input.now, input.now, JSON.stringify(DEFAULT_BUSINESS_SETTINGS))
    return { connection: this.getConnection(input.id)!, created: true }
  }

  setSettings(id: string, settings: BusinessSettings, now: number): void {
    this.db.prepare("UPDATE tgbiz_connections SET settings = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(settings), now, id)
  }

  /** Telegram says the connection ended: keep the row (the owner's settings), delete everything customers wrote. */
  markDisconnected(id: string, now: number): void {
    this.db.prepare("UPDATE tgbiz_connections SET tg_enabled = 0, disconnected_at = COALESCE(disconnected_at, ?), updated_at = ? WHERE id = ?").run(now, now, id)
    this.purgeConnectionData(id)
  }

  /** Forget the connection altogether (its settings too, and the blocked ids). */
  removeConnection(id: string): boolean {
    this.purgeConnectionData(id, false)
    return changed(this.db.prepare("DELETE FROM tgbiz_connections WHERE id = ?").run(id)) > 0
  }

  /**
   * Every stored customer message, draft, name and chat row of the connection. With `keepBlocked` (the default) the
   * ids of blocked customers stay, as bare ids with no name, so that a purge or a reconnect never unblocks anyone.
   */
  purgeConnectionData(id: string, keepBlocked = true): void {
    this.db.prepare("DELETE FROM tgbiz_messages WHERE connection_id = ?").run(id)
    this.db.prepare("DELETE FROM tgbiz_drafts WHERE connection_id = ?").run(id)
    this.db.prepare(`DELETE FROM tgbiz_chats WHERE connection_id = ?${keepBlocked ? " AND blocked = 0" : ""}`).run(id)
    if (keepBlocked) this.db.prepare("UPDATE tgbiz_chats SET customer_name = '', customer_username = NULL, paused_until = NULL, last_owner_at = NULL, last_customer_at = NULL, last_lead_at = NULL, lead_hash = NULL, handover_at = NULL WHERE connection_id = ?").run(id)
  }

  // ── customer chats ──────────────────────────────────────────────────────

  getChat(connectionId: string, chatId: string): BizChat | null {
    const row = this.db.prepare("SELECT * FROM tgbiz_chats WHERE connection_id = ? AND chat_id = ?").get(connectionId, chatId) as Raw | undefined
    return row ? toChat(row) : null
  }

  getChatByRef(ref: number): BizChat | null {
    const row = this.db.prepare("SELECT * FROM tgbiz_chats WHERE ref = ?").get(ref) as Raw | undefined
    return row ? toChat(row) : null
  }

  listChats(connectionId: string): BizChat[] {
    return (this.db.prepare("SELECT * FROM tgbiz_chats WHERE connection_id = ? ORDER BY COALESCE(last_customer_at, created_at) DESC").all(connectionId) as Raw[]).map(toChat)
  }

  upsertChat(input: { connectionId: string; chatId: string; name: string; username: string | null; now: number }): BizChat {
    this.db.prepare(
      "INSERT INTO tgbiz_chats (connection_id, chat_id, customer_name, customer_username, created_at) VALUES (?, ?, ?, ?, ?) " +
      "ON CONFLICT(connection_id, chat_id) DO UPDATE SET customer_name = CASE WHEN excluded.customer_name <> '' THEN excluded.customer_name ELSE tgbiz_chats.customer_name END, customer_username = COALESCE(excluded.customer_username, tgbiz_chats.customer_username)",
    ).run(input.connectionId, input.chatId, input.name, input.username, input.now)
    return this.getChat(input.connectionId, input.chatId)!
  }

  private patchChat(connectionId: string, chatId: string, column: string, value: unknown): void {
    this.db.prepare(`UPDATE tgbiz_chats SET ${column} = ? WHERE connection_id = ? AND chat_id = ?`).run(value, connectionId, chatId)
  }

  /** When the owner was last active in the connection: the newest message he wrote in any of its chats. */
  lastOwnerActivity(connectionId: string): number | null {
    return num((this.db.prepare("SELECT MAX(last_owner_at) AS n FROM tgbiz_chats WHERE connection_id = ?").get(connectionId) as { n: number | null }).n)
  }

  setBlocked(connectionId: string, chatId: string, blocked: boolean): void { this.patchChat(connectionId, chatId, "blocked", blocked ? 1 : 0) }
  setPausedUntil(connectionId: string, chatId: string, until: number | null): void { this.patchChat(connectionId, chatId, "paused_until", until) }
  setLastOwnerAt(connectionId: string, chatId: string, at: number): void { this.patchChat(connectionId, chatId, "last_owner_at", at) }
  setLastCustomerAt(connectionId: string, chatId: string, at: number): void { this.patchChat(connectionId, chatId, "last_customer_at", at) }
  setHandoverAt(connectionId: string, chatId: string, at: number | null): void { this.patchChat(connectionId, chatId, "handover_at", at) }
  setLead(connectionId: string, chatId: string, at: number, hash: string): void {
    this.db.prepare("UPDATE tgbiz_chats SET last_lead_at = ?, lead_hash = ? WHERE connection_id = ? AND chat_id = ?").run(at, hash, connectionId, chatId)
  }

  // ── messages ────────────────────────────────────────────────────────────

  addMessage(input: { connectionId: string; chatId: string; messageId: number; role: BizRole; text: string; ts: number }): void {
    this.db.prepare("INSERT INTO tgbiz_messages (connection_id, chat_id, message_id, role, text, ts) VALUES (?, ?, ?, ?, ?, ?)")
      .run(input.connectionId, input.chatId, input.messageId, input.role, input.text, input.ts)
  }

  /** Keeps only the newest `keep` messages of the chat (a cap on what one customer can make us store). */
  trimChat(connectionId: string, chatId: string, keep: number): void {
    this.db.prepare("DELETE FROM tgbiz_messages WHERE connection_id = ? AND chat_id = ? AND id NOT IN (SELECT id FROM tgbiz_messages WHERE connection_id = ? AND chat_id = ? ORDER BY id DESC LIMIT ?)")
      .run(connectionId, chatId, connectionId, chatId, keep)
  }

  /** The newest `limit` messages of the chat, oldest first. */
  recentMessages(connectionId: string, chatId: string, limit: number, since = 0): BizMessage[] {
    const rows = this.db.prepare("SELECT * FROM tgbiz_messages WHERE connection_id = ? AND chat_id = ? AND ts >= ? ORDER BY ts DESC, id DESC LIMIT ?").all(connectionId, chatId, since, limit) as Raw[]
    return rows.reverse().map((row) => ({ id: Number(row.id), messageId: Number(row.message_id), role: row.role === "agent" ? "agent" : row.role === "owner" ? "owner" : "customer", text: String(row.text), ts: Number(row.ts) }))
  }

  messageCount(connectionId: string, chatId: string): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM tgbiz_messages WHERE connection_id = ? AND chat_id = ?").get(connectionId, chatId) as { n: number }).n)
  }

  /** Newest customer message time of the chat (to notice a message that arrived while the agent was writing). */
  lastCustomerMessageId(connectionId: string, chatId: string): number {
    return Number((this.db.prepare("SELECT COALESCE(MAX(id), 0) AS n FROM tgbiz_messages WHERE connection_id = ? AND chat_id = ? AND role = 'customer'").get(connectionId, chatId) as { n: number }).n)
  }

  editMessage(connectionId: string, chatId: string, messageId: number, newText: string): boolean {
    return changed(this.db.prepare("UPDATE tgbiz_messages SET text = ? WHERE connection_id = ? AND chat_id = ? AND message_id = ? AND role = 'customer'").run(newText, connectionId, chatId, messageId)) > 0
  }

  deleteMessages(connectionId: string, chatId: string, messageIds: number[]): number {
    let total = 0
    for (const id of messageIds) total += changed(this.db.prepare("DELETE FROM tgbiz_messages WHERE connection_id = ? AND chat_id = ? AND message_id = ?").run(connectionId, chatId, id))
    return total
  }

  /** Deletes everything older than the cutoff; chat rows that are left without messages and are older go too. Returns the number of messages deleted. */
  purgeOlderThan(connectionId: string, cutoff: number): number {
    const removed = changed(this.db.prepare("DELETE FROM tgbiz_messages WHERE connection_id = ? AND ts < ?").run(connectionId, cutoff))
    this.db.prepare("DELETE FROM tgbiz_drafts WHERE connection_id = ? AND created_at < ?").run(connectionId, cutoff)
    this.db.prepare(
      "DELETE FROM tgbiz_chats WHERE connection_id = ? AND COALESCE(last_customer_at, created_at) < ? AND blocked = 0 " +
      "AND NOT EXISTS (SELECT 1 FROM tgbiz_messages m WHERE m.connection_id = tgbiz_chats.connection_id AND m.chat_id = tgbiz_chats.chat_id)",
    ).run(connectionId, cutoff)
    return removed
  }

  // ── drafts ──────────────────────────────────────────────────────────────

  addDraft(input: { connectionId: string; chatId: string; replyTo: number | null; text: string; now: number }): BizDraft {
    const result = this.db.prepare("INSERT INTO tgbiz_drafts (connection_id, chat_id, reply_to, text, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)")
      .run(input.connectionId, input.chatId, input.replyTo, input.text, input.now) as { lastInsertRowid?: number | bigint }
    return this.getDraft(Number(result.lastInsertRowid))!
  }

  getDraft(id: number): BizDraft | null {
    const row = this.db.prepare("SELECT * FROM tgbiz_drafts WHERE id = ?").get(id) as Raw | undefined
    return row ? toDraft(row) : null
  }

  pendingDrafts(connectionId: string): BizDraft[] {
    return (this.db.prepare("SELECT * FROM tgbiz_drafts WHERE connection_id = ? AND status = 'pending' ORDER BY id").all(connectionId) as Raw[]).map(toDraft)
  }

  setDraftOwnerMessage(id: number, ownerMessageId: number): void { this.db.prepare("UPDATE tgbiz_drafts SET owner_message_id = ? WHERE id = ?").run(ownerMessageId, id) }

  /** Moves a pending draft to its final state; false when it was not pending any more (a double tap). */
  resolveDraft(id: number, status: "sent" | "rejected"): boolean {
    return changed(this.db.prepare("UPDATE tgbiz_drafts SET status = ? WHERE id = ? AND status = 'pending'").run(status, id)) > 0
  }

  /** A draft whose send failed goes back to pending, so the owner can tap again. */
  reopenDraft(id: number): void { this.db.prepare("UPDATE tgbiz_drafts SET status = 'pending' WHERE id = ? AND status = 'sent'").run(id) }

  /** A claimed draft that can never be sent (the chat is gone, blocked or has no reply right). */
  discardDraft(id: number): void { this.db.prepare("UPDATE tgbiz_drafts SET status = 'rejected' WHERE id = ?").run(id) }

  /** Pending drafts of a chat go away (the owner took the chat over, or blocked it). */
  rejectPendingDrafts(connectionId: string, chatId: string): void {
    this.db.prepare("UPDATE tgbiz_drafts SET status = 'rejected' WHERE connection_id = ? AND chat_id = ? AND status = 'pending'").run(connectionId, chatId)
  }
}
