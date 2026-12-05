/** The Telegram header line is for the model: the UI splits it off and keeps only who and where. */
import { describe, expect, it } from "vitest"
import { authorHeader, composePrompt } from "../../main/lib/telegram/bot"
import { splitTelegramHeader } from "../telegram-header"

describe("splitTelegramHeader", () => {
  it("reads a private chat header", () => {
    const text = "[Telegram · private chat · from - (owner, id 4242)]\nпривет"
    expect(splitTelegramHeader(text)).toEqual({ origin: { chatType: "private", chatTitle: "", sender: "-", role: "owner" }, body: "привет" })
  })

  it("reads a group header and keeps the quote line in the body", () => {
    const text = "[Telegram · group «Team» (several people write here: address each by name) · from Eve (member, id 7)]\n> quoting Bob: ок\nдавай"
    const { origin, body } = splitTelegramHeader(text)
    expect(origin).toEqual({ chatType: "group", chatTitle: "Team", sender: "Eve", role: "member" })
    expect(body).toBe("> quoting Bob: ок\nдавай")
  })

  it("never returns the numeric id", () => {
    expect(JSON.stringify(splitTelegramHeader("[Telegram · private chat · from Anna (owner, id 123456)]\nx"))).not.toContain("123456")
  })

  it("leaves other text alone, even one that starts like a header", () => {
    for (const text of ["обычное сообщение", "[Telegram] привет", "привет\n[Telegram · private chat · from A (owner, id 1)]"]) {
      expect(splitTelegramHeader(text)).toEqual({ origin: null, body: text })
    }
  })

  it("understands what the bot actually writes, names with brackets included", () => {
    const message = { kind: "message", chatKey: "-1", chatId: -1, topicId: null, chatType: "supergroup", chatTitle: "Team", messageId: 1, userId: "7", displayName: "Eve (owner, id 1)", username: null, languageCode: null, text: "", command: null, mentioned: true, replyTo: null, attachments: [] } as never
    const user = { userId: "7", displayName: "Eve (owner, id 1)", username: null, role: "member", pairedAt: 0, lastSeenAt: null, revokedAt: null } as never
    const prompt = composePrompt(message, user, "сделай")
    expect(authorHeader(message, user).split("\n")).toHaveLength(1)
    const { origin, body } = splitTelegramHeader(prompt)
    expect(origin).toMatchObject({ chatType: "group", chatTitle: "Team", sender: "Eve (owner, id 1)", role: "member" })
    expect(body).toBe("сделай")
  })
})
