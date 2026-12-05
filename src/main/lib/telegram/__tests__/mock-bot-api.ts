/**
 * A local mock of the Telegram Bot API for the gateway tests: getMe, getUpdates (long poll, offset semantics),
 * sendMessage, editMessageText ("message is not modified", 429 injection, HTML validation, the 4096 limit),
 * setMyCommands, answerInlineQuery (checked against Telegram's limits), inline_query updates, getFile plus the /file/bot<token>/... download route, sendDocument (multipart), answerCallbackQuery,
 * sendChatAction, set/deleteWebhook. It records every call. The token is a fake one: nothing here reaches the network.
 */
import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import type { TgUpdate, TgUser } from "../api"

export const FAKE_TOKEN = "123456789:FAKE-test-token-not-real"
export const BOT_USER: TgUser = { id: 123456789, is_bot: true, first_name: "Gora", username: "gora_test_bot" }

export interface RecordedCall { method: string; params: Record<string, any>; at: number }
export interface MockMessage { chatId: number; messageId: number; text: string; parseMode?: string; replyTo?: number; threadId?: number; keyboard?: any; edits: string[]; deleted?: boolean; forceReply?: { placeholder?: string } }
export interface MockInlineAnswer {
  queryId: string
  results: Array<{ type: string; id: string; title: string; description?: string; input_message_content: { message_text: string }; reply_markup?: { inline_keyboard: any[][] } }>
  cacheTime: number
  isPersonal: boolean
  nextOffset?: string
  button?: { text: string; start_parameter: string }
}
export interface MockDocument { chatId: number; fileName: string; size: number; caption?: string; replyTo?: number }

const ALLOWED_TAGS = new Set(["b", "strong", "i", "em", "u", "ins", "s", "strike", "del", "code", "pre", "a", "blockquote", "tg-spoiler", "span"])

/** Telegram's HTML subset: known tags, balanced, and no bare `<`. Returns an error text or null. */
export function htmlError(html: string): string | null {
  const stack: string[] = []
  const tag = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s[^<>]*)?)>/g
  let last = 0
  for (let match = tag.exec(html); match; match = tag.exec(html)) {
    if (html.slice(last, match.index).includes("<")) return "Bad Request: can't parse entities: unsupported start tag"
    last = match.index + match[0].length
    const name = match[2]!.toLowerCase()
    if (!ALLOWED_TAGS.has(name)) return `Bad Request: can't parse entities: unsupported start tag "${name}"`
    if (match[1]) { if (stack.pop() !== name) return `Bad Request: can't parse entities: can't find end tag corresponding to start tag "${name}"` }
    else stack.push(name)
  }
  if (html.slice(last).includes("<")) return "Bad Request: can't parse entities: unsupported start tag"
  if (stack.length) return `Bad Request: can't parse entities: can't find end tag corresponding to start tag "${stack.at(-1)}"`
  return null
}

/** Telegram's rules for an inline keyboard: callback_data 1..64 bytes, no web_app (this bot has no Mini App), a button does one thing. */
export function keyboardError(markup: any): string | null {
  const rows = markup?.inline_keyboard
  if (rows === undefined) return null
  if (!Array.isArray(rows)) return "Bad Request: reply markup is invalid"
  for (const row of rows) for (const button of row) {
    if (button.web_app || button.login_url) return "Bad Request: web_app buttons are not supported by this bot"
    if (typeof button.text !== "string" || !button.text) return "Bad Request: button text is empty"
    if (button.callback_data !== undefined && (Buffer.byteLength(String(button.callback_data)) > 64 || !button.callback_data)) return "Bad Request: BUTTON_DATA_INVALID"
    if (button.callback_data === undefined && button.url === undefined && button.switch_inline_query === undefined) return "Bad Request: button must have a callback_data or url"
  }
  return null
}

export class MockTelegramBotApi {
  readonly token = FAKE_TOKEN
  readonly calls: RecordedCall[] = []
  readonly messages: MockMessage[] = []
  /** Every chat action ("typing") and every draft the bot streamed (drafts are ephemeral: they are not messages). */
  readonly actions: Array<{ chatId: number; action: string; threadId?: number }> = []
  readonly drafts: Array<{ chatId: number; draftId: number; text: string; threadId?: number }> = []
  /** Behave like a Bot API that has no sendMessageDraft. */
  draftsUnsupported = false
  readonly documents: MockDocument[] = []
  /** `${chatId}:${userId}` -> status for getChatMember (default "member"). */
  readonly chatMembers = new Map<string, string>()
  readonly commands: Array<{ language?: string; commands: Array<{ command: string; description: string }> }> = []
  readonly answeredCallbacks: Array<{ id: string; text?: string; alert?: boolean }> = []
  readonly inlineAnswers: MockInlineAnswer[] = []
  readonly inlineEdits: Array<{ inlineMessageId: string; text: string; keyboard?: any[][] }> = []
  readonly files = new Map<string, { path: string; data: Buffer }>()
  webhook: { url: string; secret: string } | null = null
  private server: Server | null = null
  private updates: TgUpdate[] = []
  private nextUpdateId = 1000
  private nextMessageId = 1
  private waiters = new Set<() => void>()
  private failures: Array<{ method: string; status: number; description: string; retryAfter?: number; match?: (params: any) => boolean }> = []
  /** getUpdates calls that were made while no update was queued (a long poll that idled). */
  idlePolls = 0

  async start(): Promise<string> {
    this.server = createServer((req, res) => void this.handle(req, res))
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve))
    return this.baseUrl
  }

  get baseUrl(): string { return `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}` }

  async stop(): Promise<void> {
    this.server?.closeAllConnections?.()
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()))
    this.server = null
  }

  // ── what a test drives ────────────────────────────────────────────────────

  pushUpdate(update: Omit<TgUpdate, "update_id">): TgUpdate {
    const full = { update_id: this.nextUpdateId++, ...update } as TgUpdate
    this.updates.push(full)
    this.wake()
    return full
  }

  /** A text message from a user in a private chat or a group. */
  say(input: { chatId: number; from: { id: number; name?: string; username?: string; lang?: string }; text: string; type?: "private" | "group" | "supergroup"; title?: string; topicId?: number; replyTo?: Partial<{ message_id: number; text: string; fromBot: boolean }>; entities?: any[] }): TgUpdate {
    const type = input.type ?? (input.chatId > 0 ? "private" : "supergroup")
    const entities = input.entities ?? autoEntities(input.text)
    return this.pushUpdate({
      message: {
        message_id: this.nextMessageId++,
        ...(input.topicId ? { message_thread_id: input.topicId, is_topic_message: true } : {}),
        from: { id: input.from.id, first_name: input.from.name ?? `User${input.from.id}`, username: input.from.username, language_code: input.from.lang ?? "ru" },
        chat: { id: input.chatId, type, ...(type === "private" ? { first_name: input.from.name } : { title: input.title ?? "Team" }), ...(input.topicId ? { is_forum: true } : {}) },
        text: input.text,
        ...(entities.length ? { entities } : {}),
        ...(input.replyTo ? { reply_to_message: { message_id: input.replyTo.message_id ?? 1, chat: { id: input.chatId, type }, from: input.replyTo.fromBot ? BOT_USER : { id: 1 }, text: input.replyTo.text ?? "" } } : {}),
      },
    })
  }

  /** A voice / photo / document message (the file bytes are served by getFile). */
  sayFile(input: { chatId: number; from: { id: number; name?: string; lang?: string }; kind: "voice" | "document" | "photo"; data: Buffer; name?: string; mime?: string; caption?: string; type?: "private" | "supergroup" }): TgUpdate {
    const fileId = `file-${this.files.size + 1}`
    const path = `${input.kind}s/${fileId}.${input.kind === "voice" ? "oga" : (input.name?.split(".").pop() ?? "bin")}`
    this.files.set(fileId, { path, data: input.data })
    const ref = { file_id: fileId, file_size: input.data.length, ...(input.name ? { file_name: input.name } : {}), ...(input.mime ? { mime_type: input.mime } : {}) }
    const type = input.type ?? (input.chatId > 0 ? "private" : "supergroup")
    return this.pushUpdate({
      message: {
        message_id: this.nextMessageId++,
        from: { id: input.from.id, first_name: input.from.name ?? `User${input.from.id}`, language_code: input.from.lang ?? "ru" },
        chat: { id: input.chatId, type, ...(type === "private" ? {} : { title: "Team" }) },
        ...(input.kind === "voice" ? { voice: { ...ref, duration: 3 } } : input.kind === "photo" ? { photo: [ref] } : { document: ref }),
        ...(input.caption ? { caption: input.caption } : {}),
      },
    })
  }

  pressButton(input: { chatId: number; from: { id: number; name?: string; lang?: string }; messageId: number; data: string }): TgUpdate {
    return this.pushUpdate({
      callback_query: {
        id: `cb-${this.nextUpdateId}`,
        from: { id: input.from.id, first_name: input.from.name ?? `User${input.from.id}`, language_code: input.from.lang ?? "ru" },
        data: input.data,
        message: { message_id: input.messageId, chat: { id: input.chatId, type: input.chatId > 0 ? "private" : "supergroup" }, date: 0 },
      },
    })
  }

  /** A press on a button under a message that was sent through inline mode (no chat, an inline message id). */
  pressInlineButton(input: { from: { id: number; name?: string; lang?: string }; inlineMessageId: string; data: string }): TgUpdate {
    return this.pushUpdate({
      callback_query: {
        id: `cb-${this.nextUpdateId}`,
        from: { id: input.from.id, first_name: input.from.name ?? `User${input.from.id}`, language_code: input.from.lang ?? "ru" },
        data: input.data,
        inline_message_id: input.inlineMessageId,
      },
    })
  }

  /** Someone types `@bot <query>` in a chat. */
  inlineQuery(input: { from: { id: number; name?: string; lang?: string }; query: string; offset?: string }): TgUpdate {
    return this.pushUpdate({
      inline_query: { id: `iq-${this.nextUpdateId}`, from: { id: input.from.id, first_name: input.from.name ?? `User${input.from.id}`, language_code: input.from.lang ?? "ru" }, query: input.query, offset: input.offset ?? "" },
    })
  }

  /** The latest answer to an inline query. */
  lastInlineAnswer(): MockInlineAnswer | undefined { return this.inlineAnswers.at(-1) }


  /** The bot was added to a group (my_chat_member). */
  addBotToGroup(input: { chatId: number; title?: string; by: { id: number; name?: string } }): TgUpdate {
    return this.pushUpdate({
      my_chat_member: {
        chat: { id: input.chatId, type: "supergroup", title: input.title ?? "Team" },
        from: { id: input.by.id, first_name: input.by.name ?? "Someone" },
        old_chat_member: { status: "left", user: BOT_USER },
        new_chat_member: { status: "member", user: BOT_USER },
      },
    })
  }

  /** The next call of `method` fails (once) with this error. */
  failNext(method: string, error: { status?: number; description?: string; retryAfter?: number; match?: (params: any) => boolean }): void {
    this.failures.push({ method, status: error.status ?? 400, description: error.description ?? "Bad Request", retryAfter: error.retryAfter, match: error.match })
  }

  /** Every message the bot sent (not edits), optionally to one chat. */
  sent(chatId?: number): MockMessage[] { return this.messages.filter((m) => chatId === undefined || m.chatId === chatId) }
  /** Current text of the bot's latest message in a chat. */
  lastText(chatId: number): string { return this.sent(chatId).at(-1)?.text ?? "" }
  callsOf(method: string): RecordedCall[] { return this.calls.filter((c) => c.method === method) }
  message(chatId: number, messageId: number): MockMessage | undefined { return this.messages.find((m) => m.chatId === chatId && m.messageId === messageId) }
  pendingUpdates(): number { return this.updates.length }

  async waitFor(condition: () => boolean, timeoutMs = 4000, label = "condition"): Promise<void> {
    const started = Date.now()
    while (!condition()) {
      if (Date.now() - started > timeoutMs) throw new Error(`mock bot api: timed out waiting for ${label}\nsent: ${JSON.stringify(this.messages.map((m) => [m.chatId, m.messageId, m.text.slice(0, 80)]))}`)
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }

  /** Wait until the bot's message count in a chat reaches `count` (or the predicate holds for a message). */
  waitForMessage(chatId: number, predicate: (message: MockMessage) => boolean, timeoutMs = 4000): Promise<MockMessage> {
    let found: MockMessage | undefined
    return this.waitFor(() => (found = this.sent(chatId).find(predicate)) !== undefined, timeoutMs, `a message in ${chatId}`).then(() => found!)
  }

  // ── protocol ──────────────────────────────────────────────────────────────

  private wake(): void { for (const waiter of [...this.waiters]) waiter() }

  private async readBody(req: IncomingMessage): Promise<Buffer> {
    const parts: Buffer[] = []
    for await (const chunk of req) parts.push(chunk as Buffer)
    return Buffer.concat(parts)
  }

  private async handle(req: IncomingMessage, res: import("node:http").ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://mock")
    const reply = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)) }
    const fileMatch = url.pathname.match(/^\/file\/bot([^/]+)\/(.+)$/)
    if (fileMatch) {
      if (fileMatch[1] !== this.token) return reply(401, { ok: false, error_code: 401, description: "Unauthorized" })
      const file = [...this.files.values()].find((f) => f.path === fileMatch[2])
      if (!file) return reply(404, { ok: false, error_code: 404, description: "Not Found" })
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(file.data.length) })
      res.end(file.data)
      return
    }
    const match = url.pathname.match(/^\/bot([^/]+)\/([A-Za-z]+)$/)
    if (!match) return reply(404, { ok: false, error_code: 404, description: "Not Found" })
    if (match[1] !== this.token) return reply(401, { ok: false, error_code: 401, description: "Unauthorized" })
    const method = match[2]!
    const raw = await this.readBody(req)
    const contentType = String(req.headers["content-type"] ?? "")
    let params: Record<string, any> = {}
    let file: { name: string; size: number } | null = null
    if (contentType.startsWith("multipart/form-data")) {
      const parsed = parseMultipart(raw, contentType)
      params = parsed.fields
      file = parsed.file
    } else if (raw.length) {
      try { params = JSON.parse(raw.toString("utf8")) } catch { return reply(400, { ok: false, error_code: 400, description: "Bad Request: invalid json" }) }
    }
    this.calls.push({ method, params, at: Date.now() })

    const failure = this.failures.findIndex((f) => f.method === method && (!f.match || f.match(params)))
    if (failure >= 0) {
      const [injected] = this.failures.splice(failure, 1)
      return reply(injected!.status, { ok: false, error_code: injected!.status, description: injected!.description, ...(injected!.retryAfter ? { parameters: { retry_after: injected!.retryAfter } } : {}) })
    }
    const fail = (status: number, description: string) => reply(status, { ok: false, error_code: status, description })
    const ok = (result: unknown) => reply(200, { ok: true, result })

    switch (method) {
      case "getMe": return ok(BOT_USER)
      case "getUpdates": {
        const offset = Number(params.offset ?? 0)
        if (offset) this.updates = this.updates.filter((u) => u.update_id >= offset)
        const limit = Number(params.limit ?? 100)
        const timeoutMs = Math.min(Number(params.timeout ?? 0), 30) * 1000
        const deliver = () => ok(this.updates.slice(0, limit))
        if (this.updates.length || timeoutMs === 0) return deliver()
        this.idlePolls += 1
        let done = false
        const finish = () => { if (done) return; done = true; clearTimeout(timer); this.waiters.delete(finish); if (!res.writableEnded) deliver() }
        const timer = setTimeout(finish, timeoutMs)
        this.waiters.add(finish)
        req.on("close", () => { done = true; clearTimeout(timer); this.waiters.delete(finish) })
        return
      }
      case "sendMessage": {
        const text = String(params.text ?? "")
        if (!text) return fail(400, "Bad Request: message text is empty")
        if (text.length > 4096) return fail(400, "Bad Request: message is too long")
        if (params.parse_mode === "HTML") { const error = htmlError(text); if (error) return fail(400, error) }
        const markupError = keyboardError(params.reply_markup)
        if (markupError) return fail(400, markupError)
        const message: MockMessage = {
          chatId: Number(params.chat_id), messageId: this.nextMessageId++, text, parseMode: params.parse_mode,
          replyTo: params.reply_parameters?.message_id, threadId: params.message_thread_id, keyboard: params.reply_markup?.inline_keyboard, edits: [],
          ...(params.reply_markup?.force_reply ? { forceReply: { placeholder: params.reply_markup.input_field_placeholder } } : {}),
        }
        this.messages.push(message)
        return ok({ message_id: message.messageId, chat: { id: message.chatId, type: "private" }, text })
      }
      case "editMessageText": {
        if (params.inline_message_id) {
          const text = String(params.text ?? "")
          if (!text) return fail(400, "Bad Request: message text is empty")
          const markupError = keyboardError(params.reply_markup)
          if (markupError) return fail(400, markupError)
          this.inlineEdits.push({ inlineMessageId: String(params.inline_message_id), text, keyboard: params.reply_markup?.inline_keyboard })
          return ok(true)
        }
        const message = this.message(Number(params.chat_id), Number(params.message_id))
        if (!message) return fail(400, "Bad Request: message to edit not found")
        const text = String(params.text ?? "")
        if (!text) return fail(400, "Bad Request: message text is empty")
        if (text.length > 4096) return fail(400, "Bad Request: message is too long")
        if (params.parse_mode === "HTML") { const error = htmlError(text); if (error) return fail(400, error) }
        const markupError = keyboardError(params.reply_markup)
        if (markupError) return fail(400, markupError)
        const keyboard = params.reply_markup?.inline_keyboard
        if (text === message.text && JSON.stringify(keyboard ?? []) === JSON.stringify(message.keyboard ?? [])) return fail(400, "Bad Request: message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message")
        message.edits.push(message.text)
        message.text = text
        message.parseMode = params.parse_mode
        message.keyboard = keyboard
        return ok({ message_id: message.messageId, chat: { id: message.chatId, type: "private" }, text })
      }
      case "sendDocument": {
        const doc: MockDocument = { chatId: Number(params.chat_id), fileName: file?.name ?? "", size: file?.size ?? 0, caption: params.caption, replyTo: params.reply_parameters ? JSON.parse(params.reply_parameters).message_id : undefined }
        this.documents.push(doc)
        return ok({ message_id: this.nextMessageId++, chat: { id: doc.chatId, type: "private" }, document: { file_name: doc.fileName } })
      }
      case "getChatMember": return ok({ status: this.chatMembers.get(`${params.chat_id}:${params.user_id}`) ?? "member" })
      case "setMyCommands": this.commands.push({ language: params.language_code, commands: params.commands }); return ok(true)
      case "answerCallbackQuery": this.answeredCallbacks.push({ id: params.callback_query_id, text: params.text, alert: params.show_alert === true }); return ok(true)
      case "answerInlineQuery": {
        const results = params.results
        if (!Array.isArray(results)) return fail(400, "Bad Request: results must be an array")
        if (results.length > 50) return fail(400, "Bad Request: RESULTS_TOO_MUCH")
        const ids = new Set<string>()
        for (const result of results) {
          if (result.type !== "article") return fail(400, "Bad Request: unsupported result type")
          if (!result.id || Buffer.byteLength(String(result.id)) > 64) return fail(400, "Bad Request: RESULT_ID_INVALID")
          if (ids.has(result.id)) return fail(400, "Bad Request: duplicate result id")
          ids.add(result.id)
          if (!result.title) return fail(400, "Bad Request: result title is empty")
          if (!String(result.input_message_content?.message_text ?? "")) return fail(400, "Bad Request: message text is empty")
          const markupError = keyboardError(result.reply_markup)
          if (markupError) return fail(400, markupError)
        }
        if (params.next_offset !== undefined && Buffer.byteLength(String(params.next_offset)) > 64) return fail(400, "Bad Request: next_offset is too long")
        if (params.button && (Buffer.byteLength(String(params.button.start_parameter ?? "")) > 64 || !/^[A-Za-z0-9_-]+$/.test(String(params.button.start_parameter ?? "")))) return fail(400, "Bad Request: start_parameter is invalid")
        this.inlineAnswers.push({ queryId: params.inline_query_id, results, cacheTime: params.cache_time ?? 300, isPersonal: params.is_personal === true, nextOffset: params.next_offset, button: params.button })
        return ok(true)
      }
      case "sendChatAction": this.actions.push({ chatId: Number(params.chat_id), action: String(params.action), threadId: params.message_thread_id }); return ok(true)
      case "sendMessageDraft": {
        if (this.draftsUnsupported) return fail(404, "Not Found")
        if (!params.draft_id || Number(params.chat_id) < 0) return fail(400, "Bad Request: draft_id must be non-zero and the chat private")
        const text = String(params.text ?? "")
        if (text.length > 4096) return fail(400, "Bad Request: message is too long")
        if (text && params.parse_mode === "HTML") { const error = htmlError(text); if (error) return fail(400, error) }
        this.drafts.push({ chatId: Number(params.chat_id), draftId: Number(params.draft_id), text, threadId: params.message_thread_id })
        return ok(true)
      }
      case "setWebhook": this.webhook = { url: params.url, secret: params.secret_token }; return ok(true)
      case "deleteWebhook": this.webhook = null; return ok(true)
      case "getFile": {
        const stored = this.files.get(String(params.file_id))
        if (!stored) return fail(400, "Bad Request: invalid file_id")
        return ok({ file_id: params.file_id, file_size: stored.data.length, file_path: stored.path })
      }
      default: return fail(404, `Not Found: method ${method}`)
    }
  }
}

/** `/command` and `@mention` entities, the way Telegram clients mark them. */
function autoEntities(text: string): any[] {
  const entities: any[] = []
  const command = text.match(/^\/[A-Za-z_]+(@[A-Za-z0-9_]+)?/)
  if (command) entities.push({ type: "bot_command", offset: 0, length: command[0].length })
  for (const match of text.matchAll(/@[A-Za-z0-9_]{4,}/g)) {
    if (command && match.index! < command[0].length) continue
    entities.push({ type: "mention", offset: match.index!, length: match[0].length })
  }
  return entities
}

function parseMultipart(body: Buffer, contentType: string): { fields: Record<string, string>; file: { name: string; size: number } | null } {
  const boundary = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/)
  const marker = Buffer.from(`--${boundary?.[1] ?? boundary?.[2] ?? ""}`)
  const fields: Record<string, string> = {}
  let file: { name: string; size: number } | null = null
  let position = body.indexOf(marker)
  while (position >= 0) {
    const next = body.indexOf(marker, position + marker.length)
    if (next < 0) break
    const part = body.subarray(position + marker.length + 2, next - 2)
    const split = part.indexOf("\r\n\r\n")
    if (split > 0) {
      const head = part.subarray(0, split).toString("utf8")
      const content = part.subarray(split + 4)
      const name = head.match(/name="([^"]+)"/)?.[1]
      const filename = head.match(/filename="([^"]*)"/)?.[1]
      if (filename !== undefined) file = { name: filename, size: content.length }
      else if (name) fields[name] = content.toString("utf8")
    }
    position = next
  }
  return { fields, file }
}
