/**
 * Telegram update -> what the bot understands: a normalized message, a button press or the bot being added to a chat,
 * and the one decision "should the bot answer this?". Under Telegram's privacy mode a group delivers commands,
 * @mentions and replies to the bot, which are exactly the triggers; the "all messages" mode of a chat adds the rest.
 */
import type { TgCallbackQuery, TgChatMemberUpdate, TgEntity, TgInlineQuery, TgMessage, TgUpdate } from "./api"
import type { TgChatKind, TgChatMode } from "./store"

export interface Attachment { kind: "photo" | "document" | "voice" | "audio"; fileId: string; name: string; mime: string | null; size: number | null }

export interface InboundMessage {
  kind: "message"
  chatKey: string
  chatId: number
  topicId: number | null
  chatType: TgChatKind
  chatTitle: string
  messageId: number
  userId: string
  displayName: string
  username: string | null
  languageCode: string | null
  /** The text without the command and without @botname. */
  text: string
  /** The text as written (mentions and the command kept): what the group's history stores. */
  rawText?: string
  command: { name: string; args: string } | null
  mentioned: boolean
  replyTo: { messageId: number; fromBot: boolean; author: string; text: string } | null
  attachments: Attachment[]
}

export interface InboundCallback {
  kind: "callback"
  id: string
  chatKey: string
  chatId: number
  topicId: number | null
  chatType: TgChatKind
  messageId: number
  userId: string
  displayName: string
  languageCode: string | null
  data: string
  /** The button is under a message sent through inline mode: no chat, edit it by this id. */
  inlineMessageId: string | null
}

export interface InboundInline {
  kind: "inline"
  id: string
  userId: string
  displayName: string
  languageCode: string | null
  /** The text after @botname, as typed (a leading prefix like "p " matters, so it is not trimmed). */
  query: string
  /** The `next_offset` of the previous page, "" for the first. */
  offset: string
}

export interface InboundMembership {
  kind: "membership"
  chatKey: string
  chatId: number
  chatType: TgChatKind
  chatTitle: string
  byUserId: string
  byName: string
  /** The bot joined (member/administrator) or left (left/kicked). */
  joined: boolean
}

export type Inbound = InboundMessage | InboundCallback | InboundInline | InboundMembership

export interface BotIdentity { id: number; username: string }

const nameOf = (user: { first_name?: string; last_name?: string; username?: string; id: number }): string =>
  [user.first_name, user.last_name].filter(Boolean).join(" ").trim() || user.username || String(user.id)

export const chatKeyOf = (chatId: number | string, topicId: number | null | undefined): string => (topicId ? `${chatId}:${topicId}` : String(chatId))

function chatType(type: string): TgChatKind | null {
  return type === "private" || type === "group" || type === "supergroup" ? type : null
}

/** Telegram counts entity offsets in UTF-16 code units, like JS strings. */
function entityText(text: string, entity: TgEntity): string { return text.slice(entity.offset, entity.offset + entity.length) }

function attachmentsOf(message: TgMessage): Attachment[] {
  const out: Attachment[] = []
  if (message.photo?.length) {
    const largest = [...message.photo].sort((a, b) => (b.file_size ?? 0) - (a.file_size ?? 0))[0]!
    out.push({ kind: "photo", fileId: largest.file_id, name: `photo-${message.message_id}.jpg`, mime: "image/jpeg", size: largest.file_size ?? null })
  }
  if (message.document) out.push({ kind: "document", fileId: message.document.file_id, name: message.document.file_name ?? `file-${message.message_id}`, mime: message.document.mime_type ?? null, size: message.document.file_size ?? null })
  if (message.voice) out.push({ kind: "voice", fileId: message.voice.file_id, name: `voice-${message.message_id}.ogg`, mime: message.voice.mime_type ?? "audio/ogg", size: message.voice.file_size ?? null })
  if (message.audio) out.push({ kind: "audio", fileId: message.audio.file_id, name: message.audio.file_name ?? `audio-${message.message_id}`, mime: message.audio.mime_type ?? "audio/mpeg", size: message.audio.file_size ?? null })
  return out
}

function messageOf(message: TgMessage, bot: BotIdentity): InboundMessage | null {
  const type = chatType(message.chat.type)
  if (!type || !message.from || message.from.is_bot) return null
  // A card posted through this bot's own inline mode comes back as a message from the person: it is not a request.
  if (message.via_bot?.id === bot.id) return null
  const raw = message.text ?? message.caption ?? ""
  const entities = message.text !== undefined ? message.entities ?? [] : message.caption_entities ?? []
  const botTag = `@${bot.username}`.toLowerCase()
  let mentioned = false
  let command: InboundMessage["command"] = null
  let commandForOtherBot = false
  // Cut mentions of this bot out of the text (right to left, so the offsets stay valid).
  let text = raw
  for (const entity of [...entities].sort((a, b) => b.offset - a.offset)) {
    const piece = entityText(raw, entity)
    if (entity.type === "mention" && piece.toLowerCase() === botTag) {
      mentioned = true
      text = text.slice(0, entity.offset) + text.slice(entity.offset + entity.length)
    } else if (entity.type === "text_mention" && entity.user?.id === bot.id) {
      mentioned = true
      text = text.slice(0, entity.offset) + text.slice(entity.offset + entity.length)
    }
  }
  const first = entities.find((entity) => entity.type === "bot_command" && entity.offset === 0)
  if (first) {
    const [name, target] = entityText(raw, first).slice(1).split("@")
    if (target && target.toLowerCase() !== bot.username.toLowerCase()) commandForOtherBot = true
    else {
      if (target) mentioned = true
      const args = raw.slice(first.length).replace(new RegExp(`${botTag}\\b`, "ig"), "").trim()
      command = { name: name!.toLowerCase(), args }
      text = args
    }
  }
  if (commandForOtherBot) return null
  const topicId = message.is_topic_message ? message.message_thread_id ?? null : null
  const reply = message.reply_to_message
  return {
    kind: "message",
    chatKey: chatKeyOf(message.chat.id, type === "private" ? null : topicId),
    chatId: message.chat.id,
    topicId: type === "private" ? null : topicId,
    chatType: type,
    chatTitle: message.chat.title ?? nameOf(message.from),
    messageId: message.message_id,
    userId: String(message.from.id),
    displayName: nameOf(message.from),
    username: message.from.username ?? null,
    languageCode: message.from.language_code ?? null,
    text: text.trim(),
    rawText: raw,
    command,
    mentioned,
    replyTo: reply ? {
      messageId: reply.message_id,
      fromBot: reply.from?.id === bot.id,
      author: reply.from ? nameOf(reply.from) : "",
      text: (reply.text ?? reply.caption ?? "").slice(0, 600),
    } : null,
    attachments: attachmentsOf(message),
  }
}

function inlineOf(query: TgInlineQuery): InboundInline | null {
  if (!query.from || query.from.is_bot || typeof query.query !== "string") return null
  return { kind: "inline", id: query.id, userId: String(query.from.id), displayName: nameOf(query.from), languageCode: query.from.language_code ?? null, query: query.query, offset: typeof query.offset === "string" ? query.offset : "" }
}

function callbackOf(query: TgCallbackQuery): InboundCallback | null {
  const message = query.message
  if (!message && query.inline_message_id && typeof query.data === "string") {
    return {
      kind: "callback", id: query.id, chatKey: `inline:${query.from.id}`, chatId: 0, topicId: null, chatType: "private", messageId: 0,
      userId: String(query.from.id), displayName: nameOf(query.from), languageCode: query.from.language_code ?? null, data: query.data, inlineMessageId: query.inline_message_id,
    }
  }
  const type = message ? chatType(message.chat.type) : null
  if (!message || !type || typeof query.data !== "string") return null
  const topicId = message.is_topic_message ? message.message_thread_id ?? null : null
  return {
    kind: "callback", id: query.id, chatKey: chatKeyOf(message.chat.id, type === "private" ? null : topicId), chatId: message.chat.id, topicId, chatType: type,
    messageId: message.message_id, userId: String(query.from.id), displayName: nameOf(query.from), languageCode: query.from.language_code ?? null, data: query.data, inlineMessageId: null,
  }
}

function membershipOf(update: TgChatMemberUpdate, bot: BotIdentity): InboundMembership | null {
  if (update.new_chat_member.user.id !== bot.id) return null
  const type = chatType(update.chat.type)
  if (!type || type === "private") return null
  const status = update.new_chat_member.status
  return {
    kind: "membership", chatKey: String(update.chat.id), chatId: update.chat.id, chatType: type, chatTitle: update.chat.title ?? "",
    byUserId: String(update.from.id), byName: nameOf(update.from), joined: status === "member" || status === "administrator",
  }
}

export function normalizeUpdate(update: TgUpdate, bot: BotIdentity): Inbound | null {
  if (update.message) return messageOf(update.message, bot)
  if (update.callback_query) return callbackOf(update.callback_query)
  if (update.inline_query) return inlineOf(update.inline_query)
  if (update.my_chat_member) return membershipOf(update.my_chat_member, bot)
  return null
}

/**
 * Does this message call the bot? A private chat: always. A group: a command, an @mention, a reply to a bot message,
 * or any message of a chat in "all messages" mode.
 */
export function addressesBot(message: InboundMessage, mode: TgChatMode): boolean {
  if (message.chatType === "private") return true
  return message.command !== null || message.mentioned || message.replyTo?.fromBot === true || mode === "all"
}
