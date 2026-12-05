/** Update normalization and the group trigger rules (pure, no database). */
import { describe, expect, it } from "vitest"
import type { TgUpdate } from "../api"
import { addressesBot, chatKeyOf, normalizeUpdate, type InboundMessage } from "../router"

const bot = { id: 777, username: "gora_test_bot" }
const from = { id: 5, first_name: "Анна", last_name: "К", language_code: "ru" }

const message = (text: string, extra: Record<string, unknown> = {}, chat: Record<string, unknown> = { id: -100, type: "supergroup", title: "Team" }): TgUpdate => {
  const entities: any[] = []
  const command = text.match(/^\/\w+(@\w+)?/)
  if (command) entities.push({ type: "bot_command", offset: 0, length: command[0].length })
  for (const m of text.matchAll(/@\w{4,}/g)) if (!command || m.index! >= command[0].length) entities.push({ type: "mention", offset: m.index!, length: m[0].length })
  return { update_id: 1, message: { message_id: 10, from, chat, text, entities, ...extra } as never }
}
const msg = (update: TgUpdate) => normalizeUpdate(update, bot) as InboundMessage

describe("normalizeUpdate", () => {
  it("reads author, chat, command and strips this bot's mention", () => {
    const m = msg(message("@gora_test_bot  привет всем"))
    expect(m).toMatchObject({ kind: "message", chatKey: "-100", userId: "5", displayName: "Анна К", text: "привет всем", mentioned: true, command: null, chatType: "supergroup", chatTitle: "Team" })
    const c = msg(message("/task@gora_test_bot Catalog сделай"))
    expect(c.command).toEqual({ name: "task", args: "Catalog сделай" })
    expect(c.mentioned).toBe(true)
    expect(msg(message("/Status")).command).toEqual({ name: "status", args: "" })
  })

  it("ignores a command meant for another bot, and bots themselves", () => {
    expect(normalizeUpdate(message("/start@other_bot"), bot)).toBeNull()
    expect(normalizeUpdate(message("hi", { from: { id: 9, is_bot: true } }), bot)).toBeNull()
    expect(normalizeUpdate(message("@someone_else hi"), bot)).toMatchObject({ mentioned: false })
  })

  it("ignores a card this bot posted through its own inline mode (via_bot)", () => {
    expect(normalizeUpdate(message("Catalog · 1 задача", { via_bot: { id: bot.id, is_bot: true, username: bot.username } }, { id: 5, type: "private" }), bot)).toBeNull()
    // Another inline bot's result is the person's own message.
    expect(normalizeUpdate(message("гифка", { via_bot: { id: 1, is_bot: true, username: "gif" } }, { id: 5, type: "private" }), bot)).toMatchObject({ kind: "message" })
  })

  it("keys a forum topic as chat:topic and a private chat by its id", () => {
    const topic = msg(message("hi", { message_thread_id: 7, is_topic_message: true }))
    expect(topic).toMatchObject({ chatKey: "-100:7", topicId: 7 })
    // The thread id of a plain reply chain in a normal group is not a topic.
    expect(msg(message("hi", { message_thread_id: 7 }))).toMatchObject({ chatKey: "-100", topicId: null })
    expect(msg(message("hi", { message_thread_id: 7 }, { id: 5, type: "private" }))).toMatchObject({ chatKey: "5", topicId: null })
    expect(chatKeyOf(-100, null)).toBe("-100")
    expect(chatKeyOf(-100, 7)).toBe("-100:7")
  })

  it("reports a reply to the bot and quotes a reply to someone else", () => {
    const toBot = msg(message("а подробнее?", { reply_to_message: { message_id: 3, chat: { id: -100, type: "supergroup" }, from: { id: 777, is_bot: true }, text: "ответ бота" } }))
    expect(toBot.replyTo).toMatchObject({ messageId: 3, fromBot: true, text: "ответ бота" })
    const toHuman = msg(message("согласна", { reply_to_message: { message_id: 4, chat: { id: -100, type: "supergroup" }, from: { id: 6, first_name: "Борис" }, text: "давай завтра" } }))
    expect(toHuman.replyTo).toMatchObject({ fromBot: false, author: "Борис", text: "давай завтра" })
  })

  it("takes the largest photo, documents, voice and audio, with caption text", () => {
    const m = msg({ update_id: 2, message: { message_id: 11, from, chat: { id: 5, type: "private" }, caption: "смотри", photo: [{ file_id: "s", file_size: 10 }, { file_id: "l", file_size: 900 }], document: { file_id: "d", file_name: "a.csv", mime_type: "text/csv", file_size: 7 }, voice: { file_id: "v", duration: 2 } } as never })
    expect(m.text).toBe("смотри")
    expect(m.attachments.map((a) => [a.kind, a.fileId, a.name])).toEqual([["photo", "l", "photo-11.jpg"], ["document", "d", "a.csv"], ["voice", "v", "voice-11.ogg"]])
  })

  it("reads button presses and the bot being added or removed", () => {
    const press = normalizeUpdate({ update_id: 3, callback_query: { id: "c1", from, data: "b:2", message: { message_id: 20, chat: { id: -100, type: "supergroup" } } as never } }, bot)
    expect(press).toMatchObject({ kind: "callback", data: "b:2", messageId: 20, chatKey: "-100", userId: "5" })
    const added = normalizeUpdate({ update_id: 4, my_chat_member: { chat: { id: -100, type: "supergroup", title: "Team" }, from, old_chat_member: { status: "left", user: { id: 777 } }, new_chat_member: { status: "member", user: { id: 777 } } } }, bot)
    expect(added).toMatchObject({ kind: "membership", joined: true, chatTitle: "Team", byUserId: "5" })
    const other = normalizeUpdate({ update_id: 5, my_chat_member: { chat: { id: -100, type: "supergroup" }, from, old_chat_member: { status: "left", user: { id: 1 } }, new_chat_member: { status: "member", user: { id: 1 } } } }, bot)
    expect(other).toBeNull()
  })
})

describe("addressesBot", () => {
  const base = { chatType: "supergroup", command: null, mentioned: false, replyTo: null } as unknown as InboundMessage
  it("answers every private message", () => expect(addressesBot({ ...base, chatType: "private" }, "mention")).toBe(true))
  it("answers a group only when addressed: command, mention, reply to the bot", () => {
    expect(addressesBot(base, "mention")).toBe(false)
    expect(addressesBot({ ...base, command: { name: "ask", args: "" } }, "mention")).toBe(true)
    expect(addressesBot({ ...base, mentioned: true }, "mention")).toBe(true)
    expect(addressesBot({ ...base, replyTo: { messageId: 1, fromBot: true, author: "", text: "" } }, "mention")).toBe(true)
    expect(addressesBot({ ...base, replyTo: { messageId: 1, fromBot: false, author: "", text: "" } }, "mention")).toBe(false)
  })
  it("answers everything in «all messages» mode", () => expect(addressesBot(base, "all")).toBe(true))
})
