/**
 * Rows of the WhatsApp Business feature. Server-local, created on first use (`CREATE TABLE IF NOT EXISTS`, no numbered
 * migration): the connection (non-secret config and automation settings), one row per customer chat, the recent
 * messages of each chat (kept only for the retention period), the drafts waiting for approval and the ids of webhook
 * messages already seen (idempotency). Message bodies are never logged. Secrets are NOT here (the vault holds them).
 */
import { getSqlite } from "../../../db"
import type { KvSqlite } from "../../../db/kv"
import { DEFAULT_BUSINESS_SETTINGS, normalizeSettings, whatsappSettingsSchema, type BusinessSettings } from "../../core/settings"
import type { BizRole } from "../../core/types"
import { DEFAULT_WA_CONFIG, normalizeConfig, type WaConfig } from "./config"

type Raw = Record<string, unknown>
const text = (value: unknown): string | null => (value == null ? null : String(value))
const num = (value: unknown): number | null => (value == null ? null : Number(value))
const changed = (result: unknown): number => Number((result as { changes?: number }).changes ?? 0)

export interface WaChat {
  ref: number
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
  lastTemplateAt: number | null
  createdAt: number
}
export interface WaMessage { id: number; messageId: string; role: BizRole; text: string; ts: number }
export type WaDraftStatus = "pending" | "sent" | "rejected"
export interface WaDraft { id: number; chatId: string; replyTo: string | null; text: string; status: WaDraftStatus; createdAt: number; ownerMessageId: number | null }

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS wabiz_conn (id TEXT PRIMARY KEY, config TEXT NOT NULL, settings TEXT NOT NULL, updated_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS wabiz_chats (ref INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL UNIQUE, customer_name TEXT NOT NULL DEFAULT '', customer_username TEXT, blocked INTEGER NOT NULL DEFAULT 0, paused_until INTEGER, last_owner_at INTEGER, last_customer_at INTEGER, last_lead_at INTEGER, lead_hash TEXT, handover_at INTEGER, last_template_at INTEGER, created_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS wabiz_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, message_id TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, ts INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS wabiz_messages_chat ON wabiz_messages (chat_id, ts)",
  "CREATE TABLE IF NOT EXISTS wabiz_drafts (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, reply_to TEXT, text TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, owner_message_id INTEGER)",
  "CREATE TABLE IF NOT EXISTS wabiz_seen (message_id TEXT PRIMARY KEY, ts INTEGER NOT NULL)",
]
const prepared = new WeakSet<object>()
const CONN = "main"

const toChat = (row: Raw): WaChat => ({
  ref: Number(row.ref), chatId: String(row.chat_id), customerName: String(row.customer_name ?? ""), customerUsername: text(row.customer_username),
  blocked: Number(row.blocked) === 1, pausedUntil: num(row.paused_until), lastOwnerAt: num(row.last_owner_at), lastCustomerAt: num(row.last_customer_at),
  lastLeadAt: num(row.last_lead_at), leadHash: text(row.lead_hash), handoverAt: num(row.handover_at), lastTemplateAt: num(row.last_template_at), createdAt: Number(row.created_at),
})
const toDraft = (row: Raw): WaDraft => ({
  id: Number(row.id), chatId: String(row.chat_id), replyTo: text(row.reply_to), text: String(row.text),
  status: row.status === "sent" ? "sent" : row.status === "rejected" ? "rejected" : "pending", createdAt: Number(row.created_at), ownerMessageId: num(row.owner_message_id),
})

export class WaStore {
  constructor(private readonly handle?: KvSqlite) {}
  private get db(): KvSqlite {
    const db = this.handle ?? getSqlite()
    if (!prepared.has(db)) {
      for (const statement of SCHEMA) db.prepare(statement).run()
      prepared.add(db)
    }
    return db
  }

  // ── connection ──────────────────────────────────────────────────────────

  getConn(): { config: WaConfig; settings: BusinessSettings } {
    const row = this.db.prepare("SELECT * FROM wabiz_conn WHERE id = ?").get(CONN) as Raw | undefined
    let config: unknown = null
    let settings: unknown = null
    try { if (row) { config = JSON.parse(String(row.config)); settings = JSON.parse(String(row.settings)) } } catch { /* damaged: defaults */ }
    return { config: row ? normalizeConfig(config) : DEFAULT_WA_CONFIG, settings: normalizeSettings(settings, whatsappSettingsSchema) }
  }

  saveConn(config: WaConfig, settings: BusinessSettings, now: number): void {
    this.db.prepare("INSERT INTO wabiz_conn (id, config, settings, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET config = excluded.config, settings = excluded.settings, updated_at = excluded.updated_at")
      .run(CONN, JSON.stringify(config), JSON.stringify(settings), now)
  }

  hasConn(): boolean { return Boolean(this.db.prepare("SELECT 1 AS n FROM wabiz_conn WHERE id = ?").get(CONN)) }

  /** Every stored customer message, draft, name and chat row. Blocked ids stay as bare ids so a purge never unblocks anyone. */
  purgeData(keepBlocked = true): void {
    this.db.prepare("DELETE FROM wabiz_messages").run()
    this.db.prepare("DELETE FROM wabiz_drafts").run()
    this.db.prepare(`DELETE FROM wabiz_chats${keepBlocked ? " WHERE blocked = 0" : ""}`).run()
    if (keepBlocked) this.db.prepare("UPDATE wabiz_chats SET customer_name = '', customer_username = NULL, paused_until = NULL, last_owner_at = NULL, last_customer_at = NULL, last_lead_at = NULL, lead_hash = NULL, handover_at = NULL, last_template_at = NULL").run()
  }

  // ── idempotency ─────────────────────────────────────────────────────────

  /** true the first time an id is seen, false for a repeat (Meta retries; echoes of our own sends). */
  markSeen(messageId: string, ts: number): boolean {
    return changed(this.db.prepare("INSERT OR IGNORE INTO wabiz_seen (message_id, ts) VALUES (?, ?)").run(messageId, ts)) > 0
  }
  pruneSeen(cutoff: number): void { this.db.prepare("DELETE FROM wabiz_seen WHERE ts < ?").run(cutoff) }

  // ── chats ───────────────────────────────────────────────────────────────

  getChat(chatId: string): WaChat | null {
    const row = this.db.prepare("SELECT * FROM wabiz_chats WHERE chat_id = ?").get(chatId) as Raw | undefined
    return row ? toChat(row) : null
  }
  getChatByRef(ref: number): WaChat | null {
    const row = this.db.prepare("SELECT * FROM wabiz_chats WHERE ref = ?").get(ref) as Raw | undefined
    return row ? toChat(row) : null
  }
  listChats(): WaChat[] {
    return (this.db.prepare("SELECT * FROM wabiz_chats ORDER BY COALESCE(last_customer_at, created_at) DESC").all() as Raw[]).map(toChat)
  }
  upsertChat(input: { chatId: string; name: string; username: string | null; now: number }): WaChat {
    this.db.prepare(
      "INSERT INTO wabiz_chats (chat_id, customer_name, customer_username, created_at) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(chat_id) DO UPDATE SET customer_name = CASE WHEN excluded.customer_name <> '' THEN excluded.customer_name ELSE wabiz_chats.customer_name END, customer_username = COALESCE(excluded.customer_username, wabiz_chats.customer_username)",
    ).run(input.chatId, input.name, input.username, input.now)
    return this.getChat(input.chatId)!
  }
  private patchChat(chatId: string, column: string, value: unknown): void { this.db.prepare(`UPDATE wabiz_chats SET ${column} = ? WHERE chat_id = ?`).run(value, chatId) }
  lastOwnerActivity(): number | null { return num((this.db.prepare("SELECT MAX(last_owner_at) AS n FROM wabiz_chats").get() as { n: number | null }).n) }
  setBlocked(chatId: string, blocked: boolean): void { this.patchChat(chatId, "blocked", blocked ? 1 : 0) }
  setPausedUntil(chatId: string, until: number | null): void { this.patchChat(chatId, "paused_until", until) }
  setLastOwnerAt(chatId: string, at: number): void { this.patchChat(chatId, "last_owner_at", at) }
  setLastCustomerAt(chatId: string, at: number): void { this.patchChat(chatId, "last_customer_at", at) }
  setHandoverAt(chatId: string, at: number | null): void { this.patchChat(chatId, "handover_at", at) }
  setLastTemplateAt(chatId: string, at: number | null): void { this.patchChat(chatId, "last_template_at", at) }
  setLead(chatId: string, at: number, hash: string): void { this.db.prepare("UPDATE wabiz_chats SET last_lead_at = ?, lead_hash = ? WHERE chat_id = ?").run(at, hash, chatId) }

  // ── messages ────────────────────────────────────────────────────────────

  addMessage(input: { chatId: string; messageId: string; role: BizRole; text: string; ts: number }): void {
    this.db.prepare("INSERT INTO wabiz_messages (chat_id, message_id, role, text, ts) VALUES (?, ?, ?, ?, ?)").run(input.chatId, input.messageId, input.role, input.text, input.ts)
  }
  trimChat(chatId: string, keep: number): void {
    this.db.prepare("DELETE FROM wabiz_messages WHERE chat_id = ? AND id NOT IN (SELECT id FROM wabiz_messages WHERE chat_id = ? ORDER BY id DESC LIMIT ?)").run(chatId, chatId, keep)
  }
  recentMessages(chatId: string, limit: number, since = 0): WaMessage[] {
    const rows = this.db.prepare("SELECT * FROM wabiz_messages WHERE chat_id = ? AND ts >= ? ORDER BY ts DESC, id DESC LIMIT ?").all(chatId, since, limit) as Raw[]
    return rows.reverse().map((row) => ({ id: Number(row.id), messageId: String(row.message_id), role: row.role === "agent" ? "agent" : row.role === "owner" ? "owner" : "customer", text: String(row.text), ts: Number(row.ts) }))
  }
  messageCount(chatId: string): number { return Number((this.db.prepare("SELECT COUNT(*) AS n FROM wabiz_messages WHERE chat_id = ?").get(chatId) as { n: number }).n) }
  lastCustomerMessageId(chatId: string): number {
    return Number((this.db.prepare("SELECT COALESCE(MAX(id), 0) AS n FROM wabiz_messages WHERE chat_id = ? AND role = 'customer'").get(chatId) as { n: number }).n)
  }
  purgeOlderThan(cutoff: number): number {
    const removed = changed(this.db.prepare("DELETE FROM wabiz_messages WHERE ts < ?").run(cutoff))
    this.db.prepare("DELETE FROM wabiz_drafts WHERE created_at < ?").run(cutoff)
    this.db.prepare("DELETE FROM wabiz_chats WHERE COALESCE(last_customer_at, created_at) < ? AND blocked = 0 AND NOT EXISTS (SELECT 1 FROM wabiz_messages m WHERE m.chat_id = wabiz_chats.chat_id)").run(cutoff)
    return removed
  }

  // ── drafts ──────────────────────────────────────────────────────────────

  addDraft(input: { chatId: string; replyTo: string | null; text: string; now: number }): WaDraft {
    const result = this.db.prepare("INSERT INTO wabiz_drafts (chat_id, reply_to, text, status, created_at) VALUES (?, ?, ?, 'pending', ?)").run(input.chatId, input.replyTo, input.text, input.now) as { lastInsertRowid?: number | bigint }
    return this.getDraft(Number(result.lastInsertRowid))!
  }
  getDraft(id: number): WaDraft | null {
    const row = this.db.prepare("SELECT * FROM wabiz_drafts WHERE id = ?").get(id) as Raw | undefined
    return row ? toDraft(row) : null
  }
  pendingDrafts(): WaDraft[] { return (this.db.prepare("SELECT * FROM wabiz_drafts WHERE status = 'pending' ORDER BY id").all() as Raw[]).map(toDraft) }
  setDraftOwnerMessage(id: number, ownerMessageId: number): void { this.db.prepare("UPDATE wabiz_drafts SET owner_message_id = ? WHERE id = ?").run(ownerMessageId, id) }
  resolveDraft(id: number, status: "sent" | "rejected"): boolean { return changed(this.db.prepare("UPDATE wabiz_drafts SET status = ? WHERE id = ? AND status = 'pending'").run(status, id)) > 0 }
  reopenDraft(id: number): void { this.db.prepare("UPDATE wabiz_drafts SET status = 'pending' WHERE id = ? AND status = 'sent'").run(id) }
  discardDraft(id: number): void { this.db.prepare("UPDATE wabiz_drafts SET status = 'rejected' WHERE id = ?").run(id) }
  rejectPendingDrafts(chatId: string): void { this.db.prepare("UPDATE wabiz_drafts SET status = 'rejected' WHERE chat_id = ? AND status = 'pending'").run(chatId) }
}

export { DEFAULT_BUSINESS_SETTINGS }
