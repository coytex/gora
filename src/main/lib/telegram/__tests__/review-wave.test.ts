/**
 * Fixes of the review of the Hub/Telegram wave: bare /task, a final answer that fails to send, a run that cannot be
 * attached, memory of what the bot answered, and 429s that must not hold an answer back. Real gateway over the mock Bot API.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { TelegramApi } from "../api"
import { Sender } from "../sender"
import { createHarness, SKIP, type Harness } from "./harness"
import { FAKE_TOKEN } from "./mock-bot-api"

const OWNER = 1001
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe.skipIf(SKIP)("telegram wave review fixes", () => {
  let h: Harness
  beforeEach(async () => { h = await createHarness({ botOptions: { finishRetryMs: 5 } }) })
  afterEach(async () => { await h.close() })
  const say = (text: string) => h.mock.say({ chatId: OWNER, from: { id: OWNER, name: "Роман" }, text })

  it("a bare /task asks for the text when the chat is bound to a project, else shows the project list", async () => {
    await h.pair(OWNER, "owner", "Роман")
    say("/task")
    const list = await h.mock.waitForMessage(OWNER, (m) => m.text.startsWith("Проекты:"))
    expect(JSON.stringify(list.keyboard)).toContain("Catalog")
    const bound = say("/bind Catalog")
    await h.mock.waitForMessage(OWNER, (m) => m.replyTo === bound.message!.message_id && m.text.includes("Привязано"))
    say("/task")
    const prompt = await h.mock.waitForMessage(OWNER, (m) => m.text.includes("Что поручить проекту «Catalog»"))
    expect(prompt.forceReply).toBeDefined()
    // A name that matches nothing still gets the usage-style answer.
    say("/task Нет такого")
    await h.mock.waitForMessage(OWNER, (m) => m.text.startsWith("Не нашёл такой проект"))
  })

  it("when the final answer cannot be sent it is tried again, and then a failure notice is sent", async () => {
    await h.close()
    h = await createHarness({ botOptions: { drafts: true, finishRetryMs: 5 } })
    await h.pair(OWNER, "owner", "Роман")
    const bound = say("/bind Catalog")
    await h.mock.waitForMessage(OWNER, (m) => m.replyTo === bound.message!.message_id && m.text.includes("Привязано"))
    // One failure: the second try delivers the answer.
    h.mock.failNext("sendMessage", { status: 500, description: "Internal Server Error", match: (p) => String(p.text).includes("Ответ:") })
    const ask = say("первый вопрос")
    await h.mock.waitForMessage(OWNER, (m) => m.replyTo === ask.message!.message_id && m.text.includes("Ответ: первый вопрос"))
    expect(h.gateway.bot.wasFollowing(h.port.turns[0]!.runId)).toBe(true)
    // Two failures: the person still learns that the answer failed.
    h.mock.failNext("sendMessage", { status: 500, description: "Internal Server Error", match: (p) => String(p.text).includes("Ответ:") })
    h.mock.failNext("sendMessage", { status: 500, description: "Internal Server Error", match: (p) => String(p.text).includes("Ответ:") })
    const second = say("второй вопрос")
    await h.mock.waitForMessage(OWNER, (m) => m.replyTo === second.message!.message_id && m.text.startsWith("Не получилось"))
  })

  it("a run that cannot be attached leaves no turn behind", async () => {
    await h.pair(OWNER, "owner", "Роман")
    const bound = say("/bind Catalog")
    await h.mock.waitForMessage(OWNER, (m) => m.replyTo === bound.message!.message_id && m.text.includes("Привязано"))
    h.port.attach = () => { throw new Error("cannot attach") }
    say("вопрос")
    await sleep(100)
    expect(h.gateway.bot.chatKeysFollowing(h.port.turns[0]?.runId ?? "none")).toEqual([])
    expect((h.gateway.bot as unknown as { active: Map<string, unknown> }).active.size).toBe(0)
  })

  it("stopping the bot drops group messages older than the retention, even when nothing new arrives", async () => {
    h.store.addMessage({ chatId: "-1", messageId: 1, chatKey: "-1", userId: "1", name: "Анна", text: "старое", replyToId: null, replyName: null, ts: Date.now() - 73 * 3_600_000 })
    h.store.addMessage({ chatId: "-1", messageId: 2, chatKey: "-1", userId: "1", name: "Анна", text: "свежее", replyToId: null, replyName: null, ts: Date.now() })
    h.gateway.bot.stop()
    expect(h.store.recentMessages("-1", { since: 0, limit: 10 }).map((row) => row.text)).toEqual(["свежее"])
  })
})

describe("live edits and drafts do not wait out a rate limit", () => {
  it("a draft that gets 429 retry_after 60 fails at once (no sleep); a normal call still waits and retries", async () => {
    let calls = 0
    const sleeps: number[] = []
    const fetchImpl = (async () => {
      calls += 1
      return new Response(JSON.stringify(calls <= 2 ? { ok: false, error_code: 429, description: "Too Many Requests", parameters: { retry_after: 60 } } : { ok: true, result: true }))
    }) as typeof fetch
    const api = new TelegramApi({ token: FAKE_TOKEN, fetchImpl, sleep: async (ms) => { sleeps.push(ms) } })
    const sender = new Sender(api, { gapMs: () => 0 })
    await expect(sender.draft({ chatId: 5 }, 1, "x")).rejects.toMatchObject({ code: 429 })
    expect(sleeps).toEqual([])
    calls = 1
    await sender.edit(5, 9, "x").catch(() => undefined)
    expect(sleeps).toEqual([60_000])
    sleeps.length = 0
    calls = 0
    await expect(sender.edit(5, 9, "x", { live: true })).rejects.toMatchObject({ code: 429 })
    expect(sleeps).toEqual([])
  })
})
