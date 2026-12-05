/**
 * Regression tests for the defects found in review of the Telegram gateway: who sees what, who may stop what, topics,
 * restarts. Real gateway over the mock Bot API, like e2e.test.ts. Needs Electron's Node: `npm test -- src/main/lib/telegram`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { TgUpdate } from "../api"
import { TelegramGateway } from "../gateway"
import { BOT_TAG, createHarness, SKIP, type Harness } from "./harness"
import { BOT_USER, FAKE_TOKEN } from "./mock-bot-api"

const OWNER = 1001
const ANNA = 2002
const BORIS = 3003
const GROUP = -100500

const idOf = (update: TgUpdate): number => update.message!.message_id
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const longRun = async function* () { yield { type: "text" as const, delta: "работаю" }; await sleep(2500) }

describe.skipIf(SKIP)("telegram review fixes", () => {
  let h: Harness
  beforeEach(async () => { h = await createHarness() })
  afterEach(async () => { await h.close() })

  const say = (chatId: number, from: number, text: string, extra: Record<string, unknown> = {}) => h.mock.say({ chatId, from: { id: from, name: `U${from}` }, text, ...extra } as never)
  const reply = (chatId: number, update: TgUpdate, predicate: (text: string) => boolean = () => true) => h.mock.waitForMessage(chatId, (m) => m.replyTo === idOf(update) && predicate(m.text))
  const bindGroup = async (target: string, topicId?: number) => {
    const bound = say(GROUP, OWNER, `/bind ${target}`, topicId ? { topicId } : {})
    await reply(GROUP, bound, (text) => text.includes("Привязано"))
  }

  it("a removed user's private binding no longer gets the project's questions; a leftover binding is ignored too", async () => {
    await h.pair(OWNER, "owner")
    await h.pair(ANNA, "member", "Анна")
    const bind = say(ANNA, ANNA, "/bind Catalog")
    await reply(ANNA, bind, (text) => text.includes("Привязано"))
    h.port.ask({ id: "q-a", projectId: "p-catalog", taskTitle: "T", question: "Первый?", options: ["Да"], risk: "normal", count: 1, whyBlocking: null })
    await h.mock.waitForMessage(ANNA, (m) => m.text.includes("Первый?"))
    const before = h.mock.sent(ANNA).length

    expect(h.store.removeUser(String(ANNA), Date.now())).toBe(true)
    expect(h.store.getBinding(String(ANNA))).toBeNull()
    h.port.ask({ id: "q-b", projectId: "p-catalog", taskTitle: "T", question: "Второй?", options: ["Да"], risk: "normal", count: 1, whyBlocking: null })
    await h.mock.waitForMessage(OWNER, (m) => m.text.includes("Второй?"))
    // Even a binding row that survived (for instance a demotion path that forgets it) is not enough without a paired user.
    h.store.setBinding({ chatKey: String(ANNA), kind: "project", targetId: "p-catalog", subChatId: null, projectId: "p-catalog", updatedBy: "x", now: Date.now() })
    h.port.ask({ id: "q-c", projectId: "p-catalog", taskTitle: "T", question: "Третий?", options: ["Да"], risk: "normal", count: 1, whyBlocking: null })
    await h.mock.waitForMessage(OWNER, (m) => m.text.includes("Третий?"))
    expect(h.mock.sent(ANNA)).toHaveLength(before)
  })

  it("the owner's /projects and /tasks in a group list only public projects; in the DM the private ones show", async () => {
    await h.pair(OWNER, "owner")
    await h.allowGroup(GROUP, OWNER)
    h.port.projects[1]!.tasks.push({ id: "t-secret", title: "Тайная задача", status: "running", provider: "claude-code", model: null })
    const projects = say(GROUP, OWNER, "/projects")
    const list = await reply(GROUP, projects)
    expect(JSON.stringify(list)).toContain("Catalog")
    expect(JSON.stringify(list)).not.toContain("Secret Lab")
    const tasks = say(GROUP, OWNER, "/tasks")
    const taskList = await reply(GROUP, tasks)
    expect(JSON.stringify(taskList)).not.toContain("Тайная задача")
    const picker = say(GROUP, OWNER, "/bind")
    const choose = await reply(GROUP, picker, (text) => text.startsWith("Куда писать"))
    expect(JSON.stringify(choose)).not.toContain("Secret Lab")
    // In a private chat the owner sees everything.
    const dm = say(OWNER, OWNER, "/projects")
    expect(JSON.stringify(await reply(OWNER, dm))).toContain("Secret Lab")
    const dmTasks = say(OWNER, OWNER, "/tasks")
    expect(JSON.stringify(await reply(OWNER, dmTasks))).toContain("Тайная задача")
  })

  it("inline results for the owner's private project post no names into the chat they are chosen in", async () => {
    await h.pair(OWNER, "owner")
    h.port.projects[1]!.tasks.push({ id: "t-secret", title: "Тайная задача", status: "running", provider: "claude-code", model: null })
    h.mock.inlineQuery({ from: { id: OWNER, name: "Роман" }, query: "" })
    await h.mock.waitFor(() => h.mock.inlineAnswers.length === 1, 15000, "inline answer")
    const results = h.mock.lastInlineAnswer()!.results
    const secret = results.filter((r) => r.title.includes("Secret Lab") || r.title.includes("Тайная задача"))
    expect(secret.length).toBeGreaterThan(0)
    for (const result of secret) {
      expect(result.input_message_content.message_text).not.toMatch(/Secret Lab|Тайная задача/)
      expect(JSON.stringify(result.reply_markup ?? {})).not.toMatch(/callback_data/)
    }
    // Public ones keep their cards.
    expect(results.find((r) => r.title.includes("Catalog"))!.input_message_content.message_text).toContain("Catalog")
  })

  it("/stop of a run the bot does not track (a desktop run) is the owner's, not a member's", async () => {
    await h.pair(OWNER, "owner")
    await h.pair(ANNA, "member", "Анна")
    await h.allowGroup(GROUP, OWNER)
    await bindGroup("Contour")
    h.port.engine = longRun
    const target = await h.port.resolveTarget({ kind: "project", targetId: "p-contour" })
    await h.port.start(target, { prompt: "с десктопа", clientMessageId: "desktop-1" })
    expect(h.port.isActive(target.subChatId)).toBe(true)
    const nope = say(GROUP, ANNA, "/stop")
    await reply(GROUP, nope, (text) => text.includes("Остановить может владелец или автор"))
    expect(h.port.cancelled).toHaveLength(0)
    const ok = say(GROUP, OWNER, "/stop")
    await reply(GROUP, ok, (text) => text.includes("Остановлено") || text.includes("Останавливаю"))
    expect(h.port.cancelled).toHaveLength(1)
  })

  it("two runs in one chat: each author stops their own, neither hides the other", async () => {
    await h.pair(OWNER, "owner")
    await h.pair(ANNA, "member", "Анна")
    await h.pair(BORIS, "member", "Борис")
    await h.allowGroup(GROUP, OWNER)
    h.port.engine = longRun
    say(GROUP, ANNA, "/agent writer долго")
    await h.mock.waitFor(() => h.port.turns.length === 1, 15000, "first run")
    say(GROUP, BORIS, "/task Contour долго")
    await h.mock.waitFor(() => h.port.turns.length === 2, 15000, "second run")
    const [first, second] = h.port.turns
    // Give both runs time to be followed (registered) by the bot.
    await sleep(100)
    // Anna stops hers, although Boris's run is the newer one.
    const annaStop = say(GROUP, ANNA, "/stop")
    await reply(GROUP, annaStop)
    expect(h.port.cancelled).toEqual([first!.runId])
    const borisStop = say(GROUP, BORIS, "/stop")
    await reply(GROUP, borisStop)
    expect(h.port.cancelled).toEqual([first!.runId, second!.runId])
  })

  it("a user whose message joined someone else's batch may stop that run", async () => {
    await h.pair(OWNER, "owner")
    await h.pair(ANNA, "member", "Анна")
    await h.pair(BORIS, "member", "Борис")
    await h.allowGroup(GROUP, OWNER)
    await bindGroup("Contour")
    const release = h.port.blockNextRun()
    say(GROUP, ANNA, `${BOT_TAG} первая`)
    await h.mock.waitFor(() => h.port.turns.length === 1, 15000, "first turn")
    const second = say(GROUP, BORIS, `${BOT_TAG} вторая`)
    const third = say(GROUP, ANNA, `${BOT_TAG} третья`)
    await reply(GROUP, second, (text) => text === "В очереди (1)")
    await reply(GROUP, third, (text) => text === "В очереди (2)")
    h.port.engine = longRun
    release()
    await h.mock.waitFor(() => h.port.turns.length === 2, 15000, "merged turn")
    await reply(GROUP, third, (text) => text === "Принято в общий ответ выше.")
    expect(h.port.turns[1]!.prompt).toContain("третья")
    // The merged run answers under Boris's message; Anna's third message is in it, so she may stop it.
    const stop = say(GROUP, ANNA, "/stop")
    await reply(GROUP, stop, (text) => !text.includes("Остановить может владелец или автор"))
    expect(h.port.cancelled).toEqual([h.port.turns[1]!.runId])
  })

  it("forum topics without a binding of their own share the group's target but each gets a conversation of its own", async () => {
    await h.pair(OWNER, "owner")
    await h.allowGroup(GROUP, OWNER)
    await bindGroup("Researcher")
    const groupRow = h.store.getBinding(String(GROUP))!
    expect(groupRow.subChatId).toBeTruthy()
    const a = say(GROUP, OWNER, `${BOT_TAG} в теме пять`, { topicId: 5 })
    await reply(GROUP, a, (text) => text.startsWith("Ответ"))
    const b = say(GROUP, OWNER, `${BOT_TAG} в теме шесть`, { topicId: 6 })
    await reply(GROUP, b, (text) => text.startsWith("Ответ"))
    const [topicA, topicB] = [h.port.turns[0]!.target.subChatId, h.port.turns[1]!.target.subChatId]
    expect(new Set([topicA, topicB, groupRow.subChatId]).size).toBe(3)
    expect(h.store.getBinding(`${GROUP}:5`)).toMatchObject({ chatKey: `${GROUP}:5`, subChatId: topicA })
    expect(h.store.getBinding(`${GROUP}:6`)).toMatchObject({ chatKey: `${GROUP}:6`, subChatId: topicB })
    // The group's own row was not rewritten.
    expect(h.store.getBinding(String(GROUP))!.subChatId).toBe(groupRow.subChatId)
    // /new in a topic starts a new conversation for that topic only.
    const fresh = say(GROUP, OWNER, "/new", { topicId: 5 })
    await reply(GROUP, fresh, (text) => text.includes("Начат новый разговор"))
    await h.mock.waitFor(() => h.store.getBinding(`${GROUP}:5`)!.subChatId !== topicA, 15000, "topic 5 has a new conversation")
    expect(h.store.getBinding(String(GROUP))!.subChatId).toBe(groupRow.subChatId)
    expect(h.store.getBinding(`${GROUP}:6`)!.subChatId).toBe(topicB)
    // /unbind in a topic that only follows the group says so.
    const unbind = say(GROUP, OWNER, "/unbind", { topicId: 9 })
    await reply(GROUP, unbind, (text) => text.includes("Эта тема следует привязке группы"))
    expect(h.store.getBinding(String(GROUP))).not.toBeNull()
  })

  it("a question for a project bound in forum topics is posted in each topic, once", async () => {
    await h.pair(OWNER, "owner")
    await h.allowGroup(GROUP, OWNER)
    await bindGroup("Catalog", 7)
    await bindGroup("Catalog", 8)
    h.port.ask({ id: "q-t", projectId: "p-catalog", taskTitle: "Задача", question: "В какую тему?", options: ["Да"], risk: "normal", count: 1, whyBlocking: null })
    await h.mock.waitFor(() => h.mock.sent(GROUP).filter((m) => m.text.includes("В какую тему?")).length >= 2, 15000, "posted twice")
    await sleep(60)
    const posted = h.mock.sent(GROUP).filter((m) => m.text.includes("В какую тему?"))
    expect(posted.map((m) => m.threadId).sort()).toEqual([7, 8])
  })

  it("an answer still streaming when the gateway restarts in the same process is delivered, not marked «restarted»", async () => {
    await h.pair(OWNER, "owner")
    const bind = say(OWNER, OWNER, "/bind Catalog")
    await reply(OWNER, bind, (text) => text.includes("Привязано"))
    const release = h.port.blockNextRun()
    const ask = say(OWNER, OWNER, "долго")
    const placeholder = await h.mock.waitForMessage(OWNER, (m) => m.replyTo === idOf(ask))
    await h.mock.waitFor(() => h.mock.message(OWNER, placeholder.messageId)!.text.includes("Ответ"), 15000, "streamed text")
    // The mode changed: the same bot object stops and starts again.
    h.gateway.bot.stop()
    await h.gateway.bot.start()
    release()
    await h.mock.waitFor(() => h.mock.message(OWNER, placeholder.messageId)!.text === "Ответ: долго", 15000, "final answer after the restart")
    expect(h.mock.message(OWNER, placeholder.messageId)!.edits.some((edit) => edit.includes("Перезапуск"))).toBe(false)
    expect(h.kv.listPrefix("telegram.active.")).toHaveLength(0)
  })

  it("the stored getUpdates offset belongs to one bot: another bot starts from the beginning, the same one resumes", async () => {
    await h.gateway.stop()
    const start = async () => {
      const next = new TelegramGateway({
        store: h.store, auth: h.auth, port: h.port, kv: h.kv,
        config: { token: FAKE_TOKEN, baseUrl: h.mock.baseUrl, pollTimeoutSeconds: 1 },
        botOptions: { editIntervalMs: 15, gapMs: () => 0, ownerLocale: () => "ru" },
        sleep: async () => undefined,
      })
      await next.start()
      await h.mock.waitFor(() => h.mock.callsOf("getUpdates").length > seen, 15000, "a poll")
      await next.stop()
      return h.mock.callsOf("getUpdates")[seen]!.params.offset as number | undefined
    }
    let seen = h.mock.callsOf("getUpdates").length
    h.kv.set("telegram.offset", "5000")
    h.kv.set("telegram.offset.bot", "42")
    expect(await start()).toBeUndefined()
    seen = h.mock.callsOf("getUpdates").length
    h.kv.set("telegram.offset", "7")
    h.kv.set("telegram.offset.bot", String(BOT_USER.id))
    expect(await start()).toBe(7)
  })

  it("a card posted through the bot's own inline mode (via_bot) is not a request for the agent", async () => {
    await h.pair(OWNER, "owner")
    const bind = say(OWNER, OWNER, "/bind Catalog")
    await reply(OWNER, bind, (text) => text.includes("Привязано"))
    const before = h.mock.sent(OWNER).length
    h.mock.pushUpdate({ message: { message_id: 900, from: { id: OWNER, first_name: "Роман" }, chat: { id: OWNER, type: "private" }, text: "Catalog · 1 активных задач", via_bot: { id: BOT_USER.id, is_bot: true, username: BOT_USER.username } } as never })
    await sleep(120)
    expect(h.port.turns).toHaveLength(0)
    expect(h.mock.sent(OWNER)).toHaveLength(before)
  })
})
