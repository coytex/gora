/**
 * Telegram Business chat automation. The owner connects the bot to his own account (Telegram → Settings → Telegram
 * Business → Chatbots); Telegram then sends `business_connection` and the `business_message` family. This service:
 *
 * - accepts a connection only from a paired Gora user with the owner role (anyone else is ignored);
 * - answers customers according to the connection's settings (handler, mode leads/away/always, delay, drafts), with
 *   one toolless, isolated model call per answer (llm.ts) that sees only this customer's recent messages;
 * - keeps quiet when the owner writes in a chat himself, after a handover, and for blocked or denied customers;
 * - tells the owner what he needs to know in his private bot chat (a lead card, a handover, a draft to approve) and
 *   takes his button presses and /business;
 * - stores a customer's messages only while the agent is allowed to serve that customer (on, active, reply right, not
 *   blocked, not denied, allowed), for the retention period, and deletes them on disconnect (blocked ids stay as ids);
 * - answers later what it could not answer at once: a message that arrived while the owner counted as «around» is
 *   answered when he turns away, and a message that was waiting during a restart is picked up again on start.
 *
 * It never logs message bodies and never sends a customer's text anywhere except a short quote on the owner's card.
 */
import { createHash } from "node:crypto"
import { localeFromTag, type Locale } from "../../../../shared/i18n"
import { ownerUiLocale } from "../../i18n"
import { TelegramApiError, type TgBusinessConnection, type TgMessage, type TgUpdate } from "../api"
import { RateLimiter, type TelegramAuth } from "../auth"
import type { TelegramStore } from "../store"
import { decide, looksSensitive, nextAwayAt, ownerIsAway, servable, type ChatState, type SkipReason } from "./policy"
import { buildSystemPrompt, buildUserPrompt, parseAnswer, type AgentAnswer, type Lead } from "./prompt"
import { applyPatch, businessSettingsPatchSchema, BUSINESS_MODES, type BusinessMode, type BusinessSettings, type BusinessSettingsPatch } from "./settings"
import { BusinessStore, type BizChat, type BizConnection, type BizDraft } from "./store"
import { bizTexts, type BizText } from "./texts"
import type { BusinessLlm } from "./llm"
import { hasForeignLink, ModelCallCap, oneLine, vetAnswer } from "../../business/core/guards"

export { hasForeignLink }

/** What the service needs of the Telegram API client (`TelegramApi.call` fits). */
export interface BusinessApi { call<T>(method: string, params?: Record<string, unknown>): Promise<T> }

export interface BusinessTimers {
  /** Runs `fn` after `ms`; returns the cancel function. */
  after(fn: () => void, ms: number): () => void
  /** Runs `fn` every `ms` until the returned stop function is called. */
  every(fn: () => void, ms: number): () => void
}

const realTimers: BusinessTimers = {
  after: (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return () => clearTimeout(timer) },
  every: (fn, ms) => { const timer = setInterval(fn, ms); timer.unref?.(); return () => clearInterval(timer) },
}

export interface BusinessDeps {
  store: BusinessStore
  tgStore: TelegramStore
  modelCap?: ModelCallCap
  auth: TelegramAuth
  llm: BusinessLlm
  now?: () => number
  timers?: BusinessTimers
  /** Only ids, codes and counts: never a message body. */
  log?: (message: string) => void
  ownerLocale?: () => Locale
  typingEveryMs?: number
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const MAX_STORED_CHARS = 2000
const CHAT_MESSAGES_PER_MINUTE = 8
/** The newest messages kept per customer chat, and the model calls one connection and the whole service may make per hour. */
const MAX_CHAT_MESSAGES = 200
/** Telegram lets a business bot answer a chat for 24 hours after the customer wrote. */
const REPLY_WINDOW_MS = DAY
/** After a restart, answers wait at least this long (the gateway attaches its API client meanwhile). */
const RECOVER_MIN_DELAY_MS = 5000
const LEAD_CARD_GAP_MS = 10 * MINUTE
const FAILURE_NOTICE_GAP_MS = HOUR
const SWEEP_EVERY_MS = HOUR
const TG_CALLBACK_PREFIX = "tb:"

/** Business updates and the buttons/commands of this feature. */
const isBusinessUpdate = (update: TgUpdate): boolean =>
  Boolean(update.business_connection || update.business_message || update.edited_business_message || update.deleted_business_messages)

const MEDIA_KINDS = ["photo", "voice", "audio", "video", "video_note", "animation", "sticker", "document", "location", "contact", "poll", "venue"] as const

/** A message's text for storage: its text or caption, or a marker for media (the model reads English markers). */
export function storedText(message: TgMessage): string {
  const text = (message.text ?? message.caption ?? "").trim()
  const media = MEDIA_KINDS.find((kind) => (message as unknown as Record<string, unknown>)[kind] !== undefined)
  const marker = media ? `[${media}]` : ""
  return [marker, text].filter(Boolean).join(" ").slice(0, MAX_STORED_CHARS)
}

const nameOf = (user: { first_name?: string; last_name?: string; username?: string; id: number }): string =>
  [user.first_name, user.last_name].filter(Boolean).join(" ").trim() || user.username || String(user.id)

/** The rights Telegram granted: the keys of `rights` that are true (older shape: `can_reply`). */
export function rightsOf(connection: TgBusinessConnection): string[] {
  const rights = Object.entries(connection.rights ?? {}).filter(([, value]) => value === true).map(([key]) => key)
  if (connection.can_reply === true && !rights.includes("can_reply")) rights.push("can_reply")
  return rights
}

export interface BusinessOverviewConnection {
  id: string
  ownerUserId: string
  ownerName: string
  tgEnabled: boolean
  canReply: boolean
  canRead: boolean
  rights: string[]
  connectedAt: number
  disconnectedAt: number | null
  settings: BusinessSettings
  chats: number
  pendingDrafts: number
}

export interface BusinessChatView {
  ref: number
  customerId: string
  name: string
  username: string | null
  blocked: boolean
  pausedUntil: number | null
  lastCustomerAt: number | null
  messages: number
}

export class BusinessServiceError extends Error {
  constructor(readonly code: "not_found" | "bad_input", message: string) { super(message) }
}

export class BusinessService {
  readonly store: BusinessStore
  private api: BusinessApi | null = null
  private readonly now: () => number
  private readonly timers: BusinessTimers
  private readonly log: (message: string) => void
  private readonly ownerLocale: () => Locale
  private readonly limiter: RateLimiter
  /** Waiting answers by `connection:chat` (the reply delay; a newer customer message replaces the wait). */
  private readonly pending = new Map<string, () => void>()
  /** One thing at a time per customer chat. */
  private readonly chains = new Map<string, Promise<unknown>>()
  /** The customer's Telegram language, to word the hand-over note (memory only). */
  private readonly languages = new Map<string, string>()
  private readonly noticed = new Map<string, number>()
  /** Start times of recent model calls (an hour window), per connection and overall. */
  private readonly modelCap: ModelCallCap
  private stopSweeper: (() => void) | null = null
  private lastSweep = 0

  constructor(private readonly deps: BusinessDeps) {
    this.store = deps.store
    this.now = deps.now ?? Date.now
    this.timers = deps.timers ?? realTimers
    this.log = deps.log ?? (() => undefined)
    this.ownerLocale = deps.ownerLocale ?? ownerUiLocale
    this.limiter = new RateLimiter(this.now)
    this.modelCap = deps.modelCap ?? new ModelCallCap(this.now)
  }

  /** The gateway gives the service its API client once it exists. */
  attach(api: BusinessApi): void { this.api = api }

  /** The attached Telegram API client (other business channels send their owner cards through it), or null before the bot runs. */
  getApi(): BusinessApi | null { return this.api }

  /** Another business channel (WhatsApp) takes the updates it recognises (its own buttons) before this service looks at them. */
  private readonly extensions: Array<{ handles(update: TgUpdate): boolean; handleUpdate(update: TgUpdate): Promise<void> }> = []
  use(extension: { handles(update: TgUpdate): boolean; handleUpdate(update: TgUpdate): Promise<void> }): void { this.extensions.push(extension) }

  start(): void {
    this.stopSweeper?.()
    this.stopSweeper = this.timers.every(() => this.sweep(), SWEEP_EVERY_MS)
    this.sweep()
    this.recover()
  }

  /** Answers that were waiting when the service stopped (a deploy, a token change): the newest message of the chat is still the customer's. */
  private recover(): void {
    try {
      const now = this.now()
      for (const connection of this.store.listConnections()) {
        if (!connection.settings.enabled || !this.usable(connection.id)) continue
        const drafts = this.store.pendingDrafts(connection.id)
        for (const chat of this.store.listChats(connection.id)) {
          if (chat.lastCustomerAt === null || now - chat.lastCustomerAt > REPLY_WINDOW_MS) continue
          if (!this.awaitsAnswer(connection.id, chat.chatId) || drafts.some((draft) => draft.chatId === chat.chatId)) continue
          const decision = this.decideFor(connection, chat, now)
          if (decision.answer) this.schedule(connection, chat.chatId, RECOVER_MIN_DELAY_MS)
          else if (decision.reason === "owner-around") this.deferAway(connection, chat)
        }
      }
    } catch (error) { this.log(`business recovery failed: ${error instanceof Error ? error.message : String(error)}`) }
  }

  private awaitsAnswer(connectionId: string, chatId: string): boolean {
    return this.store.recentMessages(connectionId, chatId, 1).at(-1)?.role === "customer"
  }

  /** The policy decision for a chat: the owner counts as active when he wrote in any chat of the connection. */
  private decideFor(connection: BizConnection, chat: BizChat, now: number) {
    const state: ChatState = { customerId: chat.chatId, blocked: chat.blocked, pausedUntil: chat.pausedUntil, lastOwnerAt: this.store.lastOwnerActivity(connection.id) }
    return decide({ settings: connection.settings, tgEnabled: connection.tgEnabled, canReply: connection.canReply, chat: state, now })
  }

  /** A model call may start: under the hourly cap of this connection and of the whole service. */
  private takeModelCall(connectionId: string): boolean { return this.modelCap.take(connectionId) }

  stop(): void {
    this.stopSweeper?.()
    this.stopSweeper = null
    for (const cancel of this.pending.values()) cancel()
    this.pending.clear()
  }

  /** Resolves when no answer is being written or sent (tests, and a clean stop). */
  async idle(): Promise<void> {
    while (this.chains.size) await Promise.allSettled([...this.chains.values()])
  }

  // ── routing ─────────────────────────────────────────────────────────────

  private isOwner(userId: string | undefined): boolean {
    return userId !== undefined && this.deps.auth.userFor(userId)?.role === "owner"
  }

  /** Is this update for the business feature? Business updates, its buttons (`tb:`) and /business from a paired owner. */
  handles(update: TgUpdate): boolean {
    if (this.extensions.some((extension) => extension.handles(update))) return true
    if (isBusinessUpdate(update)) return true
    if (update.callback_query?.data?.startsWith(TG_CALLBACK_PREFIX)) return true
    const message = update.message
    return Boolean(message?.text && message.chat.type === "private" && /^\/business(@\w+)?(\s|$)/i.test(message.text) && this.isOwner(String(message.from?.id)))
  }

  /** Never throws: a broken update is logged (without its text) and skipped. */
  async handleUpdate(update: TgUpdate): Promise<void> {
    const extension = this.extensions.find((candidate) => candidate.handles(update))
    if (extension) return extension.handleUpdate(update)
    try {
      if (update.business_connection) await this.onConnection(update.business_connection)
      else if (update.business_message) await this.onMessage(update.business_message)
      else if (update.edited_business_message) this.onEdited(update.edited_business_message)
      else if (update.deleted_business_messages) this.onDeleted(update.deleted_business_messages)
      else if (update.callback_query) await this.onCallback(update.callback_query)
      else if (update.message) await this.onCommand(update.message)
    } catch (error) {
      this.log(`business update ${update.update_id} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private audit(userId: string | null, action: string, target?: string | null, ok = true): void {
    try { this.deps.tgStore.audit({ ts: this.now(), userId, chatKey: null, action, target, ok }) } catch { /* the log never stops the feature */ }
  }

  private ownerTexts(): BizText { return bizTexts(this.ownerLocale()) }

  private async call<T>(method: string, params: Record<string, unknown>): Promise<T | null> {
    if (!this.api) return null
    try { return await this.api.call<T>(method, params) } catch (error) {
      this.log(`business ${method} failed: ${error instanceof TelegramApiError ? `${error.code} ${error.description}` : "network"}`)
      return null
    }
  }

  // ── connections ─────────────────────────────────────────────────────────

  private async onConnection(update: TgBusinessConnection): Promise<void> {
    const ownerId = String(update.user.id)
    // Only a paired Gora owner may connect the bot to his account: for anyone else the update is dropped and nothing is stored.
    if (!this.isOwner(ownerId)) { this.audit(ownerId, "biz.connection.denied", null, false); return }
    const before = this.store.getConnection(update.id)
    if (before && before.ownerUserId !== ownerId) { this.audit(ownerId, "biz.connection.denied", null, false); return }
    const { connection, created } = this.store.upsertConnection({
      id: update.id, ownerUserId: ownerId, userChatId: String(update.user_chat_id), tgEnabled: update.is_enabled === true, rights: rightsOf(update), now: this.now(),
    })
    const t = this.ownerTexts()
    if (!connection.tgEnabled) {
      this.cancelPendingOf(connection.id)
      // Disconnected or revoked: customer data goes with the connection.
      this.store.markDisconnected(connection.id, this.now())
      this.audit(ownerId, "biz.connection.disconnected")
      if (before && before.tgEnabled) await this.tellOwner(connection, t("disconnected"))
      return
    }
    this.audit(ownerId, created ? "biz.connection.created" : "biz.connection.updated")
    if (created) await this.tellOwner(connection, t("connected", { name: nameOf(update.user) }))
    else if (before && (before.canReply && !connection.canReply)) await this.tellOwner(connection, t("noReplyRight"))
    else if (before && !before.tgEnabled) await this.tellOwner(connection, t("reconnected"))
  }

  private cancelPendingOf(connectionId: string): void {
    for (const [key, cancel] of this.pending) if (key.startsWith(`${connectionId}:`)) { cancel(); this.pending.delete(key) }
  }

  /** The connection when it may be served right now: known, active, and its owner is still a paired owner. */
  private usable(connectionId: string): BizConnection | null {
    const connection = this.store.getConnection(connectionId)
    if (!connection || !connection.tgEnabled || connection.disconnectedAt !== null) return null
    return this.isOwner(connection.ownerUserId) ? connection : null
  }

  // ── messages ────────────────────────────────────────────────────────────

  private async onMessage(message: TgMessage): Promise<void> {
    const connectionId = message.business_connection_id
    if (!connectionId || message.chat.type !== "private") return
    const connection = this.usable(connectionId)
    if (!connection) return
    // What the bot itself sent for the owner, and Telegram's own away/greeting messages, are not the owner typing.
    if (message.sender_business_bot || message.is_from_offline) return
    const from = message.from
    if (!from || from.is_bot) return
    const now = this.now()
    const chatId = String(message.chat.id)
    this.maybeSweep()

    if (String(from.id) === connection.ownerUserId) {
      // The owner writes in a customer chat himself: the agent steps back, whatever it was about to say.
      // His words are kept only in a chat the agent already serves (a row exists) and only while it is on; a chat
      // without a row gets one (no name, no text) just to hold the pause, and only while the agent is on.
      const known = this.store.getChat(connectionId, chatId)
      if (!known && !connection.settings.enabled) return
      const chat = known ?? this.store.upsertChat({ connectionId, chatId, name: "", username: null, now })
      const text = storedText(message)
      if (known && text && connection.settings.enabled) this.store.addMessage({ connectionId, chatId, messageId: message.message_id, role: "owner", text, ts: now })
      this.store.setLastOwnerAt(connectionId, chatId, now)
      this.store.setPausedUntil(connectionId, chatId, now + connection.settings.takeoverPauseMinutes * MINUTE)
      this.store.rejectPendingDrafts(connectionId, chat.chatId)
      this.cancelPending(connectionId, chatId)
      this.audit(connection.ownerUserId, "biz.owner.takeover", chatId)
      return
    }
    if (String(from.id) !== chatId) return

    // Nothing is stored for a customer the agent may not serve: agent off, no reply right, blocked, denied, not allowed.
    const served = servable({ settings: connection.settings, tgEnabled: connection.tgEnabled, canReply: connection.canReply, blocked: this.store.getChat(connectionId, chatId)?.blocked ?? false, customerId: chatId })
    if (!served.answer) { this.skipped(connection, chatId, served.reason); return }
    const text = storedText(message)
    if (!text) return
    // The limiter runs before anything is stored: a flood from one customer costs neither a model call nor rows.
    if (!this.limiter.take(`${connectionId}:${chatId}`, CHAT_MESSAGES_PER_MINUTE).ok) { this.audit(connection.ownerUserId, "biz.skip.rate", chatId); return }
    const chat = this.store.upsertChat({ connectionId, chatId, name: nameOf(from), username: from.username ?? null, now })
    this.store.addMessage({ connectionId, chatId, messageId: message.message_id, role: "customer", text, ts: now })
    this.store.trimChat(connectionId, chatId, MAX_CHAT_MESSAGES)
    this.store.setLastCustomerAt(connectionId, chatId, now)
    if (from.language_code) this.languages.set(`${connectionId}:${chatId}`, from.language_code)

    const decision = this.decideFor(connection, chat, now)
    if (!decision.answer) {
      this.skipped(connection, chatId, decision.reason)
      // The owner is around now: answer when he turns away, if the customer is still unanswered then.
      if (decision.reason === "owner-around") this.deferAway(connection, { ...chat, lastCustomerAt: now })
      return
    }
    this.schedule(connection, chatId)
  }

  private skipped(connection: BizConnection, chatId: string, reason: SkipReason): void {
    // «Disabled» is the normal state of a connection nobody configured: not worth a journal line per message.
    if (reason !== "disabled") this.audit(connection.ownerUserId, `biz.skip.${reason}`, chatId)
    if (reason === "no-reply-right" && connection.settings.enabled) void this.noticeOnce(connection, `noreply:${connection.id}`, this.ownerTexts()("noReplyRight"))
  }

  private onEdited(message: TgMessage): void {
    const connectionId = message.business_connection_id
    if (!connectionId || !this.usable(connectionId) || message.sender_business_bot) return
    const text = storedText(message)
    if (text) this.store.editMessage(connectionId, String(message.chat.id), message.message_id, text)
  }

  /** A customer deleted a message: it is gone from our store too. */
  private onDeleted(deleted: { business_connection_id: string; chat: { id: number }; message_ids: number[] }): void {
    if (!this.store.getConnection(deleted.business_connection_id)) return
    const removed = this.store.deleteMessages(deleted.business_connection_id, String(deleted.chat.id), deleted.message_ids)
    if (removed) this.log(`business: ${removed} stored message(s) deleted at the customer's request`)
  }

  // ── answering ───────────────────────────────────────────────────────────

  private chain<T>(key: string, work: () => Promise<T>): Promise<T> {
    const next = (this.chains.get(key) ?? Promise.resolve()).catch(() => undefined).then(work)
    this.chains.set(key, next)
    void next.finally(() => { if (this.chains.get(key) === next) this.chains.delete(key) }).catch(() => undefined)
    return next
  }

  private cancelPending(connectionId: string, chatId: string): void {
    const key = `${connectionId}:${chatId}`
    this.pending.get(key)?.()
    this.pending.delete(key)
  }

  /** Wait the reply delay (a newer message restarts it), then answer. */
  private schedule(connection: BizConnection, chatId: string, minDelayMs = 0): void {
    this.wait(connection.id, chatId, Math.max(connection.settings.replyDelaySec * 1000, minDelayMs))
  }

  private wait(connectionId: string, chatId: string, ms: number): void {
    const key = `${connectionId}:${chatId}`
    this.pending.get(key)?.()
    const cancel = this.timers.after(() => {
      this.pending.delete(key)
      void this.chain(key, () => this.respond(connectionId, chatId)).catch((error) => this.log(`business answer failed: ${error instanceof Error ? error.message : String(error)}`))
    }, ms)
    this.pending.set(key, cancel)
  }

  /** The owner counts as around: look again at the first moment he may count as away (still inside Telegram's reply window). */
  private deferAway(connection: BizConnection, chat: BizChat): void {
    const now = this.now()
    const until = (chat.lastCustomerAt ?? now) + REPLY_WINDOW_MS
    const at = nextAwayAt(connection.settings.away, this.store.lastOwnerActivity(connection.id), now, until)
    // A second of margin: a timer may fire a hair early, and the check would find the owner still «around».
    if (at !== null) this.wait(connection.id, chat.chatId, at - now + 1000)
  }

  private typing(connection: BizConnection, chatId: string): () => void {
    if (!connection.canReply) return () => undefined
    const send = () => void this.call("sendChatAction", { business_connection_id: connection.id, chat_id: Number(chatId), action: "typing" })
    send()
    return this.timers.every(send, this.deps.typingEveryMs ?? 4000)
  }

  /** The answer to what the customer wrote last. Re-checks everything: the state may have changed during the delay. */
  async respond(connectionId: string, chatId: string): Promise<void> {
    const connection = this.usable(connectionId)
    const chat = connection ? this.store.getChat(connectionId, chatId) : null
    if (!connection || !chat) return
    const now = this.now()
    const decision = this.decideFor(connection, chat, now)
    if (!decision.answer) {
      this.skipped(connection, chatId, decision.reason)
      if (decision.reason === "owner-around" && this.awaitsAnswer(connectionId, chatId)) this.deferAway(connection, chat)
      return
    }
    const { settings } = connection
    const history = this.store.recentMessages(connectionId, chatId, 20, now - settings.retentionDays * DAY)
    const last = history.at(-1)
    // Nothing new from the customer since someone answered: nothing to say.
    if (!last || last.role !== "customer") return
    const watermark = this.store.lastCustomerMessageId(connectionId, chatId)
    const language = this.languages.get(`${connectionId}:${chatId}`)
    const recentCustomer = history.filter((message) => message.role === "customer").slice(-3).map((message) => message.text).join("\n")
    const sensitive = looksSensitive(recentCustomer)
    if (!sensitive && !this.takeModelCall(connectionId)) {
      this.audit(connection.ownerUserId, "biz.skip.cap", chatId)
      void this.noticeOnce(connection, `cap:${connectionId}`, this.ownerTexts()("capReached"), HOUR)
      return
    }

    const stopTyping = this.typing(connection, chatId)
    let answer: AgentAnswer
    try {
      if (connection.canRead) void this.call("readBusinessMessage", { business_connection_id: connection.id, chat_id: Number(chatId), message_id: last.messageId })
      if (sensitive) {
        answer = { reply: bizTexts(localeFromTag(language))("ack"), handover: true, reason: "", lead: null, flaw: "sensitive" }
      } else {
        try {
          const persona = await this.deps.llm.personaOf(settings.handler)
          const raw = await this.deps.llm.generate({ system: buildSystemPrompt(settings, persona), user: buildUserPrompt(history, chat.customerName), handler: settings.handler })
          answer = this.vet(parseAnswer(raw), settings, language)
        } catch {
          answer = { reply: "", handover: true, reason: "", lead: null, flaw: "llm" }
        }
      }
    } finally {
      stopTyping()
    }
    // A newer customer message arrived while the model wrote: its own run answers it (with this one in view).
    if (this.store.lastCustomerMessageId(connectionId, chatId) !== watermark) return
    // The owner stepped in, or the switch changed, in the meantime.
    const fresh = this.usable(connectionId)
    const freshChat = this.store.getChat(connectionId, chatId)
    if (!fresh || !freshChat) return
    const again = this.decideFor(fresh, freshChat, this.now())
    if (!again.answer) { this.skipped(fresh, chatId, again.reason); return }
    await this.deliver(fresh, freshChat, answer, last.text, last.messageId)
  }

  private vet(answer: AgentAnswer, settings: BusinessSettings, language: string | undefined): AgentAnswer { return vetAnswer(answer, settings, language) }

  private async deliver(connection: BizConnection, chat: BizChat, answer: AgentAnswer, lastCustomerText: string, replyTo: number): Promise<void> {
    const { settings } = connection
    const t = this.ownerTexts()
    const chatId = chat.chatId
    // 1. The customer first: nobody should wait for the owner's card.
    if (answer.reply) {
      if (settings.draftMode) await this.makeDraft(connection, chat, answer.reply, replyTo, lastCustomerText)
      else await this.sendToCustomer(connection, chat, answer.reply)
    }
    // 2. The owner's cards.
    if (answer.lead && (settings.mode === "leads" || answer.handover)) await this.leadCard(connection, chat, answer.lead)
    if (answer.handover) {
      this.store.setHandoverAt(connection.id, chatId, this.now())
      // The agent stays quiet until the owner answers (or gives the chat back).
      this.store.setPausedUntil(connection.id, chatId, this.now() + settings.takeoverPauseMinutes * MINUTE)
      const reason = answer.flaw ? t(`flaw.${answer.flaw}`) : answer.reason || t("noReason")
      await this.tellOwner(connection, t("handoverCard", { customer: this.customerLabel(chat), reason, last: oneLine(lastCustomerText, 300) }), this.cardKeyboard(chat, t))
      this.audit(connection.ownerUserId, "biz.handover", chatId)
    }
  }

  private customerLabel(chat: BizChat): string {
    return `${chat.customerName || chat.chatId}${chat.customerUsername ? ` (@${chat.customerUsername})` : ""}`
  }

  private cardKeyboard(chat: BizChat, t: BizText) {
    return [[{ text: t("button.own"), callback_data: `${TG_CALLBACK_PREFIX}own:${chat.ref}` }, { text: t("button.block"), callback_data: `${TG_CALLBACK_PREFIX}blk:${chat.ref}` }]]
  }

  private async leadCard(connection: BizConnection, chat: BizChat, lead: Lead): Promise<void> {
    const hash = createHash("sha1").update(JSON.stringify(lead)).digest("hex")
    const now = this.now()
    const current = this.store.getChat(connection.id, chat.chatId) ?? chat
    if (current.leadHash === hash || (current.lastLeadAt !== null && now - current.lastLeadAt < LEAD_CARD_GAP_MS)) return
    this.store.setLead(connection.id, chat.chatId, now, hash)
    const t = this.ownerTexts()
    const lines = (["name", "contact", "need", "details", "when"] as const).filter((key) => lead[key]).map((key) => `${t(`lead.${key}`)}: ${lead[key]}`)
    await this.tellOwner(connection, t("leadCard", { customer: this.customerLabel(chat), lines: lines.join("\n") }), this.cardKeyboard(chat, t))
    this.audit(connection.ownerUserId, "biz.lead", chat.chatId)
  }

  private async sendToCustomer(connection: BizConnection, chat: BizChat, text: string): Promise<boolean> {
    if (!this.api) return false
    try {
      const sent = await this.api.call<{ message_id: number }>("sendMessage", { business_connection_id: connection.id, chat_id: Number(chat.chatId), text })
      this.store.addMessage({ connectionId: connection.id, chatId: chat.chatId, messageId: sent.message_id, role: "agent", text, ts: this.now() })
      return true
    } catch (error) {
      this.log(`business sendMessage failed: ${error instanceof TelegramApiError ? `${error.code} ${error.description}` : "network"}`)
      void this.noticeOnce(connection, `sendfail:${connection.id}:${chat.chatId}`, this.ownerTexts()("sendFailed", { customer: this.customerLabel(chat) }), FAILURE_NOTICE_GAP_MS)
      return false
    }
  }

  // ── drafts ──────────────────────────────────────────────────────────────

  private async makeDraft(connection: BizConnection, chat: BizChat, text: string, replyTo: number, lastCustomerText: string): Promise<void> {
    const t = this.ownerTexts()
    // A new draft replaces the old unanswered ones of this chat.
    for (const old of this.store.pendingDrafts(connection.id).filter((draft) => draft.chatId === chat.chatId)) {
      this.store.resolveDraft(old.id, "rejected")
      if (old.ownerMessageId) await this.call("editMessageText", { chat_id: Number(connection.userChatId), message_id: old.ownerMessageId, text: t("draftReplaced"), reply_markup: { inline_keyboard: [] } })
    }
    const draft = this.store.addDraft({ connectionId: connection.id, chatId: chat.chatId, replyTo, text, now: this.now() })
    const keyboard = [
      [{ text: t("button.allow"), callback_data: `${TG_CALLBACK_PREFIX}ok:${draft.id}` }, { text: t("button.reject"), callback_data: `${TG_CALLBACK_PREFIX}no:${draft.id}` }],
      ...this.cardKeyboard(chat, t),
    ]
    const sent = await this.tellOwner(connection, t("draftCard", { customer: this.customerLabel(chat), last: oneLine(lastCustomerText, 300), draft: text }), keyboard)
    if (sent) this.store.setDraftOwnerMessage(draft.id, sent)
    this.audit(connection.ownerUserId, "biz.draft", chat.chatId)
  }

  /** sent; failed (the send failed, the draft is pending again for a retry); gone (it can never be sent); stale (already taken). */
  private async approveDraft(draft: BizDraft, connection: BizConnection): Promise<"sent" | "failed" | "gone" | "stale"> {
    // Claimed before sending: a second tap finds it already taken.
    if (!this.store.resolveDraft(draft.id, "sent")) return "stale"
    const chat = this.store.getChat(connection.id, draft.chatId)
    if (!chat || chat.blocked || !connection.tgEnabled || !connection.canReply) { this.store.discardDraft(draft.id); return "gone" }
    const ok = await this.sendToCustomer(connection, chat, draft.text)
    this.audit(connection.ownerUserId, "biz.draft.approved", draft.chatId, ok)
    if (!ok) this.store.reopenDraft(draft.id)
    return ok ? "sent" : "failed"
  }

  // ── the owner's side: /business and buttons ─────────────────────────────

  private stateOf(connection: BizConnection): "on" | "off" { return connection.settings.enabled ? "on" : "off" }

  statusText(connection: BizConnection, t: BizText = this.ownerTexts()): string {
    const { settings } = connection
    const handler = settings.handler.kind === "hub" ? t("handler.hub") : settings.handler.kind === "agent" ? t("handler.agent", { name: settings.handler.slug }) : t("handler.model", { name: [settings.handler.provider, settings.handler.model].filter(Boolean).join(" / ") })
    const away = settings.mode === "away" ? ` · ${t(ownerIsAway(settings.away, this.store.lastOwnerActivity(connection.id), this.now()) ? "status.awayNow" : "status.awayNot")}` : ""
    const lines = [
      t("status.title"),
      t("status.state", { state: t(`state.${this.stateOf(connection)}`) }),
      t("status.mode", { mode: t(`mode.${settings.mode}`) + away }),
      t("status.handler", { handler }),
      t("status.drafts", { drafts: t(settings.draftMode ? "yes" : "no") }),
      t("status.offline", { offline: t(settings.away.manualOffline ? "yes" : "no") }),
      t("status.counts", { chats: this.store.listChats(connection.id).length, pending: this.store.pendingDrafts(connection.id).length }),
    ]
    if (!connection.canReply) lines.push(t("noReplyRight"))
    return lines.join("\n")
  }

  private panelKeyboard(connection: BizConnection, t: BizText) {
    const { settings } = connection
    return [
      [{ text: t(settings.enabled ? "button.pause" : "button.resume"), callback_data: `${TG_CALLBACK_PREFIX}pw:${connection.ref}` }, { text: t(settings.away.manualOffline ? "button.online" : "button.offline"), callback_data: `${TG_CALLBACK_PREFIX}of:${connection.ref}` }],
      BUSINESS_MODES.map((mode) => ({ text: `${settings.mode === mode ? "• " : ""}${t(`mode.${mode}`)}`, callback_data: `${TG_CALLBACK_PREFIX}md:${connection.ref}:${mode}` })),
    ]
  }

  private connectionsOf(userId: string): BizConnection[] {
    return this.store.listConnections().filter((connection) => connection.ownerUserId === userId && connection.tgEnabled)
  }

  private async onCommand(message: TgMessage): Promise<void> {
    const userId = String(message.from?.id ?? "")
    if (!this.isOwner(userId)) return
    const t = this.ownerTexts()
    const connections = this.connectionsOf(userId)
    const args = (message.text ?? "").replace(/^\/business(@\w+)?/i, "").trim().toLowerCase().split(/\s+/).filter(Boolean)
    const chatId = message.chat.id
    if (!connections.length) { await this.call("sendMessage", { chat_id: chatId, text: t("noConnection") }); return }
    for (const connection of connections) {
      let current = connection
      const [verb, value] = args
      if (verb === "pause" || verb === "resume") current = this.patch(connection, { enabled: verb === "resume" })
      else if (verb === "offline" || verb === "online") current = this.patch(connection, { away: { ...connection.settings.away, manualOffline: verb === "offline" } })
      else if (verb === "mode" && (BUSINESS_MODES as readonly string[]).includes(value ?? "")) current = this.patch(connection, { mode: value as BusinessMode })
      this.audit(userId, "biz.cmd", verb ?? "status")
      await this.call("sendMessage", { chat_id: chatId, text: this.statusText(current, t), reply_markup: { inline_keyboard: this.panelKeyboard(current, t) } })
    }
  }

  private patch(connection: BizConnection, patch: BusinessSettingsPatch): BizConnection {
    const next = applyPatch(connection.settings, patch)
    this.store.setSettings(connection.id, next, this.now())
    return { ...connection, settings: next }
  }

  private async onCallback(query: NonNullable<TgUpdate["callback_query"]>): Promise<void> {
    const t = this.ownerTexts()
    const answer = (text?: string, alert = false) => this.call("answerCallbackQuery", { callback_query_id: query.id, ...(text ? { text: text.slice(0, 200) } : {}), ...(alert && text ? { show_alert: true } : {}) })
    const userId = String(query.from.id)
    if (!this.isOwner(userId)) { await answer(t("toast.ownerOnly")); return }
    const [, op = "", first = "", second = ""] = (query.data ?? "").split(":")
    const id = Number(first)
    const message = query.message
    const editPanel = async (connection: BizConnection) => {
      if (!message) return
      await this.call("editMessageText", { chat_id: message.chat.id, message_id: message.message_id, text: this.statusText(connection, t), reply_markup: { inline_keyboard: this.panelKeyboard(connection, t) } })
    }
    const chatOf = (ref: number): { chat: BizChat; connection: BizConnection } | null => {
      const chat = this.store.getChatByRef(ref)
      const connection = chat ? this.store.getConnection(chat.connectionId) : null
      return chat && connection && connection.ownerUserId === userId ? { chat, connection } : null
    }
    this.audit(userId, `biz.button.${op}`)

    if (op === "pw" || op === "of" || op === "md") {
      const connection = this.store.getConnectionByRef(id)
      if (!connection || connection.ownerUserId !== userId) { await answer(t("toast.stale")); return }
      const updated = op === "pw" ? this.patch(connection, { enabled: !connection.settings.enabled })
        : op === "of" ? this.patch(connection, { away: { ...connection.settings.away, manualOffline: !connection.settings.away.manualOffline } })
          : (BUSINESS_MODES as readonly string[]).includes(second) ? this.patch(connection, { mode: second as BusinessMode }) : connection
      await editPanel(updated)
      await answer()
      return
    }
    if (op === "own" || op === "res" || op === "blk" || op === "unb") {
      const found = chatOf(id)
      if (!found) { await answer(t("toast.stale")); return }
      const { chat, connection } = found
      let toast = ""
      let keyboard: ReturnType<BusinessService["cardKeyboard"]>
      if (op === "own") {
        this.store.setPausedUntil(connection.id, chat.chatId, this.now() + connection.settings.takeoverPauseMinutes * MINUTE)
        this.store.rejectPendingDrafts(connection.id, chat.chatId)
        this.cancelPending(connection.id, chat.chatId)
        toast = t("toast.paused", { hours: Math.max(1, Math.round(connection.settings.takeoverPauseMinutes / 60)) })
        keyboard = [[{ text: t("button.giveBack"), callback_data: `${TG_CALLBACK_PREFIX}res:${chat.ref}` }, { text: t("button.block"), callback_data: `${TG_CALLBACK_PREFIX}blk:${chat.ref}` }]]
      } else if (op === "res") {
        this.store.setPausedUntil(connection.id, chat.chatId, null)
        toast = t("toast.resumed")
        keyboard = this.cardKeyboard(chat, t)
      } else if (op === "blk") {
        this.store.setBlocked(connection.id, chat.chatId, true)
        this.store.rejectPendingDrafts(connection.id, chat.chatId)
        this.cancelPending(connection.id, chat.chatId)
        toast = t("toast.blocked")
        keyboard = [[{ text: t("button.unblock"), callback_data: `${TG_CALLBACK_PREFIX}unb:${chat.ref}` }]]
      } else {
        this.store.setBlocked(connection.id, chat.chatId, false)
        toast = t("toast.unblocked")
        keyboard = this.cardKeyboard(chat, t)
      }
      if (message) await this.call("editMessageReplyMarkup", { chat_id: message.chat.id, message_id: message.message_id, reply_markup: { inline_keyboard: keyboard } })
      await answer(toast)
      return
    }
    if (op === "ok" || op === "no") {
      const draft = this.store.getDraft(id)
      const connection = draft ? this.store.getConnection(draft.connectionId) : null
      if (!draft || !connection || connection.ownerUserId !== userId || draft.status !== "pending") {
        // A card whose draft is settled keeps no buttons.
        if (message && draft && connection?.ownerUserId === userId) await this.call("editMessageReplyMarkup", { chat_id: message.chat.id, message_id: message.message_id, reply_markup: { inline_keyboard: [] } })
        await answer(t("toast.stale"))
        return
      }
      if (op === "no") {
        this.store.resolveDraft(draft.id, "rejected")
        if (message) await this.call("editMessageText", { chat_id: message.chat.id, message_id: message.message_id, text: t("draftRejected"), reply_markup: { inline_keyboard: [] } })
        await answer(t("toast.rejected"))
        return
      }
      const outcome = await this.approveDraft(draft, connection)
      if ((outcome === "sent" || outcome === "gone") && message) await this.call("editMessageText", { chat_id: message.chat.id, message_id: message.message_id, text: t(outcome === "sent" ? "draftSent" : "draftGone"), reply_markup: { inline_keyboard: [] } })
      await answer(t(outcome === "sent" ? "toast.sent" : outcome === "stale" ? "toast.stale" : "toast.sendFailed"), outcome === "failed" || outcome === "gone")
      return
    }
    await answer(t("toast.stale"))
  }

  // ── telling the owner ───────────────────────────────────────────────────

  /** A message to the owner's private bot chat; returns its id. Plain text. */
  private async tellOwner(connection: BizConnection, text: string, keyboard?: Array<Array<{ text: string; callback_data: string }>>): Promise<number | null> {
    const sent = await this.call<{ message_id: number }>("sendMessage", { chat_id: Number(connection.userChatId), text: text.slice(0, 4000), ...(keyboard ? { reply_markup: { inline_keyboard: keyboard } } : {}) })
    return sent?.message_id ?? null
  }

  private async noticeOnce(connection: BizConnection, key: string, text: string, gap = DAY): Promise<void> {
    const last = this.noticed.get(key)
    if (last !== undefined && this.now() - last < gap) return
    this.noticed.set(key, this.now())
    if (this.noticed.size > 1000) this.noticed.clear()
    await this.tellOwner(connection, text)
  }

  // ── retention ───────────────────────────────────────────────────────────

  private maybeSweep(): void {
    if (this.now() - this.lastSweep >= 10 * MINUTE) this.sweep()
  }

  /** Deletes stored customer messages older than each connection's retention. Returns how many were deleted. */
  sweep(): number {
    this.lastSweep = this.now()
    let total = 0
    try {
      for (const connection of this.store.listConnections()) total += this.store.purgeOlderThan(connection.id, this.now() - connection.settings.retentionDays * DAY)
    } catch (error) { this.log(`business sweep failed: ${error instanceof Error ? error.message : String(error)}`) }
    return total
  }

  // ── the settings screen (tRPC) ──────────────────────────────────────────

  overview(): BusinessOverviewConnection[] {
    return this.store.listConnections().map((connection) => ({
      id: connection.id, ownerUserId: connection.ownerUserId, ownerName: this.deps.tgStore.getUser(connection.ownerUserId)?.displayName ?? connection.ownerUserId,
      tgEnabled: connection.tgEnabled, canReply: connection.canReply, canRead: connection.canRead, rights: connection.rights, connectedAt: connection.connectedAt,
      disconnectedAt: connection.disconnectedAt, settings: connection.settings,
      chats: this.store.listChats(connection.id).length, pendingDrafts: this.store.pendingDrafts(connection.id).length,
    }))
  }

  private known(connectionId: string): BizConnection {
    const connection = this.store.getConnection(connectionId)
    if (!connection) throw new BusinessServiceError("not_found", "Connection not found")
    return connection
  }

  updateSettings(connectionId: string, patch: unknown): BusinessSettings {
    const connection = this.known(connectionId)
    const parsed = businessSettingsPatchSchema.safeParse(patch)
    if (!parsed.success) throw new BusinessServiceError("bad_input", "Invalid settings")
    try {
      const next = applyPatch(connection.settings, parsed.data)
      this.store.setSettings(connectionId, next, this.now())
      if (!next.enabled) this.cancelPendingOf(connectionId)
      this.audit(null, "biz.settings", connectionId.slice(0, 8))
      return next
    } catch { throw new BusinessServiceError("bad_input", "Invalid settings") }
  }

  chats(connectionId: string): BusinessChatView[] {
    this.known(connectionId)
    return this.store.listChats(connectionId).map((chat) => ({
      ref: chat.ref, customerId: chat.chatId, name: chat.customerName, username: chat.customerUsername, blocked: chat.blocked, pausedUntil: chat.pausedUntil,
      lastCustomerAt: chat.lastCustomerAt, messages: this.store.messageCount(connectionId, chat.chatId),
    }))
  }

  setChatBlocked(connectionId: string, chatId: string, blocked: boolean): void {
    this.known(connectionId)
    this.store.setBlocked(connectionId, chatId, blocked)
    if (blocked) { this.store.rejectPendingDrafts(connectionId, chatId); this.cancelPending(connectionId, chatId) }
  }

  clearPause(connectionId: string, chatId: string): void {
    this.known(connectionId)
    this.store.setPausedUntil(connectionId, chatId, null)
  }

  /** Delete every stored customer message of the connection now (settings stay). */
  purge(connectionId: string): void {
    this.known(connectionId)
    this.cancelPendingOf(connectionId)
    this.store.purgeConnectionData(connectionId)
    this.audit(null, "biz.purge", connectionId.slice(0, 8))
  }

  /** Forget the connection altogether (Telegram may still list the bot; the owner removes it there). */
  forget(connectionId: string): boolean {
    this.cancelPendingOf(connectionId)
    const removed = this.store.removeConnection(connectionId)
    if (removed) this.audit(null, "biz.forget", connectionId.slice(0, 8))
    return removed
  }
}
