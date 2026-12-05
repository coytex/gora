/**
 * The Telegram transport: long polling by default (no public address needed; the offset survives restarts), or a
 * webhook (`setWebhook` + `POST /telegram/<secretPath>` checked against the `secret_token` header). Updates of one
 * chat run in order, chats side by side; a failing update is logged and skipped, a failing poll backs off.
 */
import { timingSafeEqual } from "node:crypto"
import type { Kv } from "../db/kv"
import { TelegramApi, TelegramApiError, type TgUpdate, type TgUser } from "./api"
import type { TelegramAuth } from "./auth"
import { TelegramBot, type BotOptions } from "./bot"
import { CAN_READ_ALL_KEY } from "./history"
import type { BusinessService } from "./business/service"
import type { GoraPort } from "./port"
import type { TelegramStore } from "./store"

type KvLike = Pick<Kv, "get" | "set" | "remove" | "getJson" | "setJson" | "listPrefix">

export interface GatewayConfig {
  token: string
  baseUrl?: string
  fetchImpl?: typeof fetch
  /** Long-poll timeout in seconds (default 25). */
  pollTimeoutSeconds?: number
  webhook?: { url: string; secretPath: string; secretToken: string } | null
}

export interface GatewayStatus {
  running: boolean
  botUsername: string | null
  mode: "polling" | "webhook"
  lastError: string | null
  startedAt: number | null
  updatesHandled: number
}

/** How long stop() waits for queued messages to go out. */
const STOP_IDLE_MS = 3000

export const OFFSET_KEY = "telegram.offset"
/** Which bot the stored offset belongs to. */
const OFFSET_BOT_KEY = "telegram.offset.bot"

/** Inline queries get a lane of their own per person: they must be answered fast, never behind a chat's long turn. */
const chatOf = (update: TgUpdate): string => update.inline_query ? `inline:${update.inline_query.from.id}` : update.business_connection ? `business:${update.business_connection.id}` : update.business_message || update.edited_business_message || update.deleted_business_messages ? `business:${(update.business_message ?? update.edited_business_message)?.chat.id ?? update.deleted_business_messages?.chat.id}` : String(update.message?.chat.id ?? update.edited_message?.chat.id ?? update.callback_query?.message?.chat.id ?? update.my_chat_member?.chat.id ?? "none")

export class TelegramGateway {
  readonly bot: TelegramBot
  readonly api: TelegramApi
  private running = false
  private abort: AbortController | null = null
  private loop: Promise<void> | null = null
  private identity: TgUser | null = null
  private lastError: string | null = null
  private startedAt: number | null = null
  private handled = 0
  private readonly chains = new Map<string, Promise<unknown>>()
  private offset: number

  constructor(private readonly deps: { store: TelegramStore; auth: TelegramAuth; port: GoraPort; kv: KvLike; config: GatewayConfig; botOptions?: BotOptions; sleep?: (ms: number) => Promise<void>; /** Telegram Business chat automation (business/): takes the business updates and its own buttons. */ business?: BusinessService }) {
    const { config } = deps
    this.api = new TelegramApi({ token: config.token, baseUrl: config.baseUrl, fetchImpl: config.fetchImpl })
    this.offset = Number(deps.kv.get(OFFSET_KEY) ?? 0) || 0
    deps.business?.attach(this.api)
    // The bot needs its own identity (mentions); it is filled in by start(), before any update is handled.
    this.bot = new TelegramBot({ ...deps, api: this.api, identity: { id: 0, username: "" }, options: deps.botOptions })
  }

  status(): GatewayStatus {
    return { running: this.running, botUsername: this.identity?.username ?? null, mode: this.deps.config.webhook ? "webhook" : "polling", lastError: this.lastError, startedAt: this.startedAt, updatesHandled: this.handled }
  }

  /** Validates the token (getMe), registers the commands, then starts receiving. Throws when the token is refused. */
  async start(): Promise<void> {
    if (this.running) return
    const me = await this.api.getMe()
    if (!me.username) throw new Error("Telegram bot has no username")
    this.identity = me
    // A stored offset of another bot (the token was replaced) would skip this bot's updates: start from the beginning.
    if (this.deps.kv.get(OFFSET_BOT_KEY) !== String(me.id)) {
      this.offset = 0
      this.deps.kv.remove(OFFSET_KEY)
      this.deps.kv.set(OFFSET_BOT_KEY, String(me.id))
    }
    this.bot.setIdentity({ id: me.id, username: me.username })
    // Privacy mode hides ordinary group messages from the bot: the group's history is then empty (settings and /allow say how to fix it).
    if (typeof me.can_read_all_group_messages === "boolean") this.deps.kv.set(CAN_READ_ALL_KEY, me.can_read_all_group_messages ? "1" : "0")
    await this.bot.registerCommands().catch((error) => { this.lastError = String(error) })
    await this.bot.start()
    this.deps.business?.start()
    this.running = true
    this.startedAt = Date.now()
    this.lastError = null
    const { webhook } = this.deps.config
    if (webhook) await this.api.setWebhook(webhook.url, webhook.secretToken)
    else {
      // A webhook left over from an earlier mode would stop getUpdates.
      await this.api.deleteWebhook().catch(() => undefined)
      this.abort = new AbortController()
      this.loop = this.poll(this.abort.signal)
    }
  }

  async stop(): Promise<void> {
    if (!this.running) return
    this.running = false
    this.abort?.abort()
    this.bot.stop()
    this.deps.business?.stop()
    await this.loop?.catch(() => undefined)
    // Whatever Telegram does not answer within a few seconds is let go: stopping must not hang on a stalled chat.
    await Promise.race([this.bot.sender.idle().catch(() => undefined), new Promise<void>((resolve) => setTimeout(resolve, STOP_IDLE_MS).unref?.())])
    if (this.deps.config.webhook) await this.api.deleteWebhook().catch(() => undefined)
    this.loop = null
    this.abort = null
  }

  /** Hand an update to its chat's queue (never waits for the answer). */
  dispatch(update: TgUpdate): Promise<void> {
    const key = chatOf(update)
    const next = (this.chains.get(key) ?? Promise.resolve()).catch(() => undefined).then(() => (this.deps.business?.handles(update) ? this.deps.business.handleUpdate(update) : this.bot.handleUpdate(update))).then(() => { this.handled += 1 })
    this.chains.set(key, next)
    void next.finally(() => { if (this.chains.get(key) === next) this.chains.delete(key) }).catch(() => undefined)
    return next
  }

  private async poll(signal: AbortSignal): Promise<void> {
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    let delay = 1000
    while (this.running && !signal.aborted) {
      try {
        const updates = await this.api.getUpdates({ offset: this.offset || undefined, timeout: this.deps.config.pollTimeoutSeconds ?? 25 }, signal)
        delay = 1000
        for (const update of updates) {
          void this.dispatch(update)
          this.offset = update.update_id + 1
        }
        if (updates.length) this.deps.kv.set(OFFSET_KEY, String(this.offset))
        this.lastError = null
      } catch (error) {
        if (signal.aborted || !this.running) return
        this.lastError = error instanceof TelegramApiError ? `${error.code} ${error.description}` : error instanceof Error ? error.message : String(error)
        // 401: the token was revoked in BotFather: stop trying so often.
        if (error instanceof TelegramApiError && error.code === 401) delay = 60_000
        await sleep(delay)
        delay = Math.min(delay * 2, 30_000)
      }
    }
  }

  /** `POST /telegram/<secretPath>` with the `secret_token` header. Returns the HTTP status. */
  handleWebhook(secretPath: string, secretHeader: string | undefined, body: string): number {
    const { webhook } = this.deps.config
    if (!this.running || !webhook || secretPath !== webhook.secretPath) return 404
    const given = Buffer.from(secretHeader ?? "")
    const wanted = Buffer.from(webhook.secretToken)
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return 401
    try {
      const update = JSON.parse(body) as TgUpdate
      if (typeof update.update_id !== "number") return 400
      void this.dispatch(update)
      return 200
    } catch { return 400 }
  }
}
