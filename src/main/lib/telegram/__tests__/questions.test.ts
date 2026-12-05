/** Owner questions in Telegram: where they go, who may answer, what happens on a restart. Needs Electron's Node. */
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../db/migrate"
import * as schema from "../../db/schema"
import type { OwnerQuestion } from "../port"
import { QuestionRelay } from "../questions"
import { TelegramStore, type TgUserRow } from "../store"
import { FakePort } from "./fake-port"
import { boundKv, SKIP } from "./harness"

const question = (extra: Partial<OwnerQuestion> = {}): OwnerQuestion => ({ id: "q1", projectId: "p1", taskTitle: "Сборка", question: "Выкатить?", options: ["Да", "Нет"], risk: "normal", count: 1, whyBlocking: null, ...extra })
const user = (id: string, role: TgUserRow["role"]): TgUserRow => ({ userId: id, displayName: `U${id}`, username: null, role, pairedAt: 0, lastSeenAt: null, revokedAt: null })

describe.skipIf(SKIP)("QuestionRelay", () => {
  let sqlite: Database.Database
  let store: TelegramStore
  let port: FakePort
  let sent: Array<{ chatId: number; html: string; keyboard?: any }>
  let edits: Array<{ chatId: number; messageId: number; html: string }>
  let relay: QuestionRelay
  const audits: string[] = []

  beforeEach(() => {
    sqlite = new Database(":memory:")
    migrateDatabase(drizzle(sqlite, { schema }) as never, REPO_MIGRATIONS_DIR)
    store = new TelegramStore(sqlite)
    port = new FakePort()
    sent = []; edits = []; audits.length = 0
    let id = 100
    const sender = {
      sendHtml: vi.fn(async (place: { chatId: number }, html: string, keyboard?: any) => { sent.push({ chatId: place.chatId, html, keyboard }); return { message_id: id++ } }),
      edit: vi.fn(async (chatId: number, messageId: number, html: string) => { edits.push({ chatId, messageId, html }) }),
    }
    relay = new QuestionRelay({ port, sender: sender as never, store, kv: boundKv(sqlite), ownerLocale: () => "ru", audit: (e) => { audits.push(`${e.action}:${e.ok ?? true}`) } })
    store.pairUser({ userId: "10", displayName: "Роман", username: null, role: "owner", now: 1 })
    store.pairUser({ userId: "11", displayName: "Вера", username: null, role: "owner", now: 1 })
    store.pairUser({ userId: "20", displayName: "Анна", username: null, role: "member", now: 1 })
  })

  it("with no chat bound to the project, every owner's DM gets it, once", async () => {
    await relay.post(question())
    await relay.post(question())
    expect(sent.map((m) => m.chatId)).toEqual([10, 11])
    expect(sent[0]!.keyboard.flat().map((b: any) => b.callback_data)).toEqual(["q:q1:0", "q:q1:1", "q:q1:t"])
  })

  it("goes to the chats bound to the project: an allowed group yes, a closed one no", async () => {
    const now = 1
    store.upsertChat({ chatId: -1, topicId: null, title: "Open", kind: "supergroup", now })
    store.upsertChat({ chatId: -2, topicId: null, title: "Closed", kind: "supergroup", now })
    store.setChatAllowed("-1", true)
    for (const key of ["-1", "-2"]) store.setBinding({ chatKey: key, kind: "project", targetId: "p1", subChatId: null, projectId: "p1", updatedBy: "10", now })
    await relay.post(question())
    expect(sent.map((m) => m.chatId)).toEqual([-1])
  })

  it("buttons are stateless: they work for a question posted before a restart", async () => {
    port.ask(question())
    await relay.post(question())
    const outcome = await relay.onButton({ data: "q:q1:1", chatId: 10, messageId: 100, user: user("10", "owner"), chatKey: "10" })
    expect(outcome.toast).toBe("Ответ отправлен.")
    // The answer carries who gave it, not only «the owner».
    expect(port.answers).toEqual([{ id: "q1", optionIndex: 1, by: { userId: "10", name: "U10", role: "owner" } }])
    expect(edits[0]!.html).toContain("Отвечено: Нет (U10)")
    expect(audits).toContain("question.answer:true")
  })

  it("viewers cannot answer; high risk is the owner's; a missing or answered question is a gentle note", async () => {
    port.ask(question({ risk: "high" }))
    await relay.post(question({ risk: "high" }))
    await relay.post(question({ id: "gone" }))
    expect((await relay.onButton({ data: "q:q1:0", chatId: 10, messageId: 100, user: user("30", "viewer"), chatKey: "10" })).toast).toBe("Отвечать могут участники и владелец.")
    expect((await relay.onButton({ data: "q:q1:0", chatId: 10, messageId: 100, user: user("20", "member"), chatKey: "10" })).toast).toBe("На этот вопрос отвечает владелец.")
    expect(port.answers).toHaveLength(0)
    expect(audits).toContain("question.answer:false")
    expect((await relay.onButton({ data: "q:gone:0", chatId: 10, messageId: 102, user: user("10", "owner"), chatKey: "10" })).toast).toBe("На этот вопрос уже ответили.")
    expect((await relay.onButton({ data: "garbage", chatId: 10, messageId: 5, user: user("10", "owner"), chatKey: "10" })).toast).toBe("Кнопка устарела.")
  })

  it("a button pressed under another message than the question's own is a stale button", async () => {
    port.ask(question())
    await relay.post(question())
    expect((await relay.onButton({ data: "q:q1:0", chatId: 10, messageId: 999, user: user("10", "owner"), chatKey: "10" })).toast).toBe("Кнопка устарела.")
    expect(port.answers).toHaveLength(0)
  })

  it("a question for a project bound in a topic goes to that topic; a removed user's private chat is skipped", async () => {
    store.upsertChat({ chatId: -1, topicId: 5, title: "Forum", kind: "supergroup", now: 1 })
    store.setChatAllowed("-1", true)
    store.setBinding({ chatKey: "-1:5", kind: "project", targetId: "p1", subChatId: null, projectId: "p1", updatedBy: "10", now: 1 })
    store.upsertChat({ chatId: 20, topicId: null, title: "Анна", kind: "private", now: 1 })
    store.setBinding({ chatKey: "20", kind: "project", targetId: "p1", subChatId: null, projectId: "p1", updatedBy: "20", now: 1 })
    store.removeUser("20", 2)
    store.setBinding({ chatKey: "20", kind: "project", targetId: "p1", subChatId: null, projectId: "p1", updatedBy: "20", now: 3 })
    const places: Array<{ chatId: number; threadId?: number | null }> = []
    const sender = { sendHtml: async (place: { chatId: number; threadId?: number | null }) => { places.push(place); return { message_id: places.length } }, edit: async () => undefined }
    const topicRelay = new QuestionRelay({ port, sender: sender as never, store, kv: boundKv(sqlite), ownerLocale: () => "ru", audit: () => undefined })
    await topicRelay.post(question())
    expect(places).toEqual([{ chatId: -1, threadId: 5 }])
  })

  it("a reply to the question's message is a free-text answer", async () => {
    port.ask(question())
    await relay.post(question())
    const messageId = sent[0]!.keyboard ? 100 : 0
    expect(relay.questionOfMessage(10, messageId)).toBe("q1")
    const note = await relay.onReply({ chatId: 10, replyToMessageId: messageId, text: "только в пятницу", user: user("10", "owner"), chatKey: "10" })
    expect(note).toBe("Ответ отправлен.")
    expect(port.answers).toEqual([{ id: "q1", text: "только в пятницу", by: { userId: "10", name: "U10", role: "owner" } }])
    expect(await relay.onReply({ chatId: 10, replyToMessageId: 999, text: "x", user: user("10", "owner"), chatKey: "10" })).toBeNull()
  })
})
