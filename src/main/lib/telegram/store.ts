/**
 * Rows of the Telegram gateway (migration 0069): users, chats, bindings and the audit log. Server-local, like
 * `api_agent_tokens`. Every statement runs against the handle it was given (the profile database by default).
 */
import { getSqlite } from "../db"
import type { KvSqlite } from "../db/kv"
import { isTelegramRole, type TelegramRole } from "../../../shared/telegram"

export interface TgUserRow {
  userId: string
  displayName: string
  username: string | null
  role: TelegramRole
  pairedAt: number
  lastSeenAt: number | null
  revokedAt: number | null
}

export type TgChatKind = "private" | "group" | "supergroup"
export type TgChatMode = "mention" | "all"

export interface TgChatRow {
  chatKey: string
  chatId: string
  topicId: string | null
  title: string
  kind: TgChatKind
  allowed: boolean
  mode: TgChatMode
  createdAt: number
}

export type TgBindingKind = "hub" | "project" | "agent"

export interface TgBindingRow {
  chatKey: string
  kind: TgBindingKind
  targetId: string
  subChatId: string | null
  projectId: string | null
  updatedBy: string
  updatedAt: number
}

/** A group message the bot received (text only): the group's history for the agent. */
export interface TgMessageRow {
  chatId: string
  messageId: number
  chatKey: string
  ts: number
  userId: string
  name: string
  text: string
  replyToId: number | null
  replyName: string | null
}

export interface TgAuditRow { id: number; ts: number; userId: string | null; chatKey: string | null; action: string; target: string | null; ok: boolean }

const MAX_AUDIT_ROWS = 2000

type Raw = Record<string, unknown>
const text = (value: unknown): string | null => (value == null ? null : String(value))
const num = (value: unknown): number | null => (value == null ? null : Number(value))

const toUser = (row: Raw): TgUserRow => ({
  userId: String(row.user_id), displayName: String(row.display_name), username: text(row.username),
  role: isTelegramRole(row.role) ? row.role : "viewer", pairedAt: Number(row.paired_at), lastSeenAt: num(row.last_seen_at), revokedAt: num(row.revoked_at),
})
const toChat = (row: Raw): TgChatRow => ({
  chatKey: String(row.chat_key), chatId: String(row.chat_id), topicId: text(row.topic_id), title: String(row.title ?? ""),
  kind: (row.kind === "private" || row.kind === "group" ? row.kind : "supergroup") as TgChatKind,
  allowed: Number(row.allowed) === 1, mode: row.mode === "all" ? "all" : "mention", createdAt: Number(row.created_at),
})
const toBinding = (row: Raw): TgBindingRow => ({
  chatKey: String(row.chat_key), kind: row.kind as TgBindingKind, targetId: String(row.target_id), subChatId: text(row.sub_chat_id),
  projectId: text(row.project_id), updatedBy: String(row.updated_by), updatedAt: Number(row.updated_at),
})

export class TelegramStore {
  constructor(private readonly handle?: KvSqlite) {}
  private get db(): KvSqlite { return this.handle ?? getSqlite() }

  // ── users ───────────────────────────────────────────────────────────────

  /** The paired user, unless the owner removed them. */
  getUser(userId: string): TgUserRow | null {
    const row = this.db.prepare("SELECT * FROM telegram_users WHERE user_id = ? AND revoked_at IS NULL").get(userId) as Raw | undefined
    return row ? toUser(row) : null
  }

  listUsers(): TgUserRow[] {
    return (this.db.prepare("SELECT * FROM telegram_users WHERE revoked_at IS NULL ORDER BY paired_at").all() as Raw[]).map(toUser)
  }

  /** A redeemed pairing code: creates the user, or restores and re-roles a removed one. */
  pairUser(input: { userId: string; displayName: string; username: string | null; role: TelegramRole; now: number }): TgUserRow {
    this.db.prepare(
      "INSERT INTO telegram_users (user_id, display_name, username, role, paired_at, last_seen_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, NULL) " +
      "ON CONFLICT(user_id) DO UPDATE SET display_name = excluded.display_name, username = excluded.username, role = excluded.role, paired_at = excluded.paired_at, last_seen_at = excluded.last_seen_at, revoked_at = NULL",
    ).run(input.userId, input.displayName, input.username, input.role, input.now, input.now)
    this.linkMember(input)
    return this.getUser(input.userId)!
  }

  /**
   * Keeps the migration's rule for people paired later: the owner's account belongs to the owner member, everyone else
   * gets a `tg_<user_id>` member, so the Team page, the licence count and `MemberStore.disable()` see them. Best effort:
   * an older database without the members tables keeps working on the Telegram role alone.
   */
  private linkMember(input: { userId: string; displayName: string; username: string | null; role: TelegramRole; now: number }): void {
    try {
      const row = this.db.prepare("SELECT member_id FROM telegram_users WHERE user_id = ?").get(input.userId) as { member_id: string | null } | undefined
      if (!row || row.member_id) return
      if (input.role === "owner") {
        this.db.prepare("UPDATE telegram_users SET member_id = (SELECT id FROM members WHERE role = 'owner' AND status = 'active' ORDER BY created_at LIMIT 1) WHERE user_id = ?").run(input.userId)
        return
      }
      const id = `tg_${input.userId}`
      const name = input.displayName.trim() || (input.username ?? "").trim() || `Telegram ${input.userId}`
      this.db.prepare("INSERT OR IGNORE INTO members (id, name, role, status, kind, terminal_enabled, name_source, created_at) VALUES (?, ?, ?, 'active', 'staff', 0, 'migration', ?)")
        .run(id, name, input.role === "viewer" ? "observer" : "member", input.now)
      this.db.prepare("UPDATE members SET status = 'active', disabled_at = NULL WHERE id = ? AND status = 'disabled'").run(id)
      this.db.prepare("UPDATE telegram_users SET member_id = ? WHERE user_id = ?").run(id, input.userId)
    } catch { /* no members tables or no member_id column yet */ }
  }

  touchUser(userId: string, now: number, displayName?: string, username?: string | null): void {
    this.db.prepare("UPDATE telegram_users SET last_seen_at = ?, display_name = COALESCE(?, display_name), username = COALESCE(?, username) WHERE user_id = ? AND revoked_at IS NULL")
      .run(now, displayName ?? null, username ?? null, userId)
  }

  setUserRole(userId: string, role: TelegramRole): boolean {
    return Number((this.db.prepare("UPDATE telegram_users SET role = ? WHERE user_id = ? AND revoked_at IS NULL").run(role, userId) as { changes?: number }).changes ?? 0) > 0
  }

  removeUser(userId: string, now: number): boolean {
    const removed = Number((this.db.prepare("UPDATE telegram_users SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(now, userId) as { changes?: number }).changes ?? 0) > 0
    // A private chat is keyed by its user id: what the person had bound there goes with them.
    if (removed) this.db.prepare("DELETE FROM telegram_bindings WHERE chat_key = ?").run(userId)
    return removed
  }

  // ── chats ───────────────────────────────────────────────────────────────

  getChat(chatKey: string): TgChatRow | null {
    const row = this.db.prepare("SELECT * FROM telegram_chats WHERE chat_key = ?").get(chatKey) as Raw | undefined
    return row ? toChat(row) : null
  }

  listChats(): TgChatRow[] {
    return (this.db.prepare("SELECT * FROM telegram_chats ORDER BY created_at").all() as Raw[]).map(toChat)
  }

  /** Remember a chat (and, for a forum topic, its group row: allow-list and mode live on the group). Returns the chat's row. */
  upsertChat(input: { chatId: number | string; topicId: number | string | null; title: string; kind: TgChatKind; now: number }): TgChatRow {
    const chatId = String(input.chatId)
    const insert = this.db.prepare(
      "INSERT INTO telegram_chats (chat_key, chat_id, topic_id, title, kind, allowed, mode, created_at) VALUES (?, ?, ?, ?, ?, ?, 'mention', ?) " +
      "ON CONFLICT(chat_key) DO UPDATE SET title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE telegram_chats.title END, kind = excluded.kind",
    )
    // A private chat is always open to its own user (the pairing check decides who may use it).
    insert.run(chatId, chatId, null, input.title, input.kind, input.kind === "private" ? 1 : 0, input.now)
    if (input.topicId != null) insert.run(`${chatId}:${input.topicId}`, chatId, String(input.topicId), input.title, input.kind, 0, input.now)
    return this.getChat(input.topicId != null ? `${chatId}:${input.topicId}` : chatId)!
  }

  setChatAllowed(chatKey: string, allowed: boolean): boolean {
    const changed = Number((this.db.prepare("UPDATE telegram_chats SET allowed = ? WHERE chat_key = ? AND kind <> 'private'").run(allowed ? 1 : 0, chatKey) as { changes?: number }).changes ?? 0) > 0
    // A group the bot may no longer speak in is not remembered either.
    if (changed && !allowed) this.purgeMessages(chatKey.split(":")[0]!)
    return changed
  }

  setChatMode(chatKey: string, mode: TgChatMode): boolean {
    return Number((this.db.prepare("UPDATE telegram_chats SET mode = ? WHERE chat_key = ?").run(mode, chatKey) as { changes?: number }).changes ?? 0) > 0
  }

  // ── bindings ────────────────────────────────────────────────────────────

  /** The chat's own binding; a forum topic without one follows its group's. */
  getBinding(chatKey: string): TgBindingRow | null {
    const own = this.db.prepare("SELECT * FROM telegram_bindings WHERE chat_key = ?").get(chatKey) as Raw | undefined
    if (own) return toBinding(own)
    const group = chatKey.split(":")[0]!
    if (group === chatKey) return null
    const fallback = this.db.prepare("SELECT * FROM telegram_bindings WHERE chat_key = ?").get(group) as Raw | undefined
    // The topic follows the group's target, not its conversation (two topics would otherwise share one chat with the agent).
    return fallback ? { ...toBinding(fallback), subChatId: null } : null
  }

  listBindings(): TgBindingRow[] {
    return (this.db.prepare("SELECT * FROM telegram_bindings ORDER BY updated_at").all() as Raw[]).map(toBinding)
  }

  setBinding(input: Omit<TgBindingRow, "updatedAt"> & { now: number }): void {
    this.db.prepare(
      "INSERT INTO telegram_bindings (chat_key, kind, target_id, sub_chat_id, project_id, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(chat_key) DO UPDATE SET kind = excluded.kind, target_id = excluded.target_id, sub_chat_id = excluded.sub_chat_id, project_id = excluded.project_id, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
    ).run(input.chatKey, input.kind, input.targetId, input.subChatId, input.projectId, input.updatedBy, input.now)
  }

  removeBinding(chatKey: string): boolean {
    return Number((this.db.prepare("DELETE FROM telegram_bindings WHERE chat_key = ?").run(chatKey) as { changes?: number }).changes ?? 0) > 0
  }

  // ── group messages (history) ────────────────────────────────────────────

  addMessage(row: TgMessageRow): void {
    this.db.prepare(
      "INSERT INTO telegram_messages (chat_id, message_id, chat_key, ts, user_id, name, text, reply_to_id, reply_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(chat_id, message_id) DO NOTHING",
    ).run(row.chatId, row.messageId, row.chatKey, row.ts, row.userId, row.name, row.text, row.replyToId, row.replyName)
  }

  /** The newest `limit` messages of one chat key since `since`, oldest first. Another chat's rows are never returned. */
  recentMessages(chatKey: string, options: { since: number; limit: number; excludeMessageId?: number }): TgMessageRow[] {
    const rows = this.db.prepare(
      "SELECT * FROM telegram_messages WHERE chat_key = ? AND ts >= ? AND message_id <> ? ORDER BY ts DESC, message_id DESC LIMIT ?",
    ).all(chatKey, options.since, options.excludeMessageId ?? -1, options.limit) as Raw[]
    return rows.reverse().map((row) => ({
      chatId: String(row.chat_id), messageId: Number(row.message_id), chatKey: String(row.chat_key), ts: Number(row.ts), userId: String(row.user_id),
      name: String(row.name), text: String(row.text), replyToId: num(row.reply_to_id), replyName: text(row.reply_name),
    }))
  }

  purgeMessagesBefore(ts: number): void { this.db.prepare("DELETE FROM telegram_messages WHERE ts < ?").run(ts) }

  /** Keep only the newest `cap` messages of a chat key. */
  capMessages(chatKey: string, cap: number): void {
    this.db.prepare(
      "DELETE FROM telegram_messages WHERE chat_key = ? AND (chat_id, message_id) NOT IN (SELECT chat_id, message_id FROM telegram_messages WHERE chat_key = ? ORDER BY ts DESC, message_id DESC LIMIT ?)",
    ).run(chatKey, chatKey, cap)
  }

  /** Everything kept of a group (all its topics): the bot was removed from it, or it was closed. */
  purgeMessages(chatId: string): void { this.db.prepare("DELETE FROM telegram_messages WHERE chat_id = ?").run(chatId) }

  // ── audit ───────────────────────────────────────────────────────────────

  audit(entry: { ts: number; userId: string | null; chatKey: string | null; action: string; target?: string | null; ok?: boolean }): void {
    this.db.prepare("INSERT INTO telegram_audit (ts, user_id, chat_key, action, target, ok) VALUES (?, ?, ?, ?, ?, ?)")
      .run(entry.ts, entry.userId, entry.chatKey, entry.action, entry.target ? entry.target.slice(0, 200) : null, entry.ok === false ? 0 : 1)
    const count = Number((this.db.prepare("SELECT COUNT(*) AS n FROM telegram_audit").get() as { n: number }).n)
    if (count > MAX_AUDIT_ROWS) this.db.prepare("DELETE FROM telegram_audit WHERE id IN (SELECT id FROM telegram_audit ORDER BY id LIMIT ?)").run(count - MAX_AUDIT_ROWS)
  }

  lastAudit(limit = 50): TgAuditRow[] {
    return (this.db.prepare("SELECT * FROM telegram_audit ORDER BY id DESC LIMIT ?").all(limit) as Raw[]).map((row) => ({
      id: Number(row.id), ts: Number(row.ts), userId: text(row.user_id), chatKey: text(row.chat_key), action: String(row.action), target: text(row.target), ok: Number(row.ok) === 1,
    }))
  }
}
