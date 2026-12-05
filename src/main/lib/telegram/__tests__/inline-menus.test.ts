/**
 * Inline mode (`@bot text` live lists) and inline keyboards (paged lists, cards, stop with confirm) end to end,
 * against the mock Bot API. No Mini App: nothing here has a web_app button. Run with `npm test -- src/main/lib/telegram`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { TgUpdate } from "../api"
import { parseInlineQuery } from "../inline"
import type { PortProjectOverview } from "../port"
import { createHarness, SKIP, type Harness } from "./harness"
import type { MockInlineAnswer, MockMessage } from "./mock-bot-api"

const OWNER = 1001
const ANNA = 2002 // member
const VIKA = 4004 // viewer
const STRANGER = 9999

const idOf = (update: TgUpdate): number => update.message!.message_id
const buttons = (message: MockMessage | undefined): Array<{ text: string; callback_data?: string; url?: string }> => (message?.keyboard ?? []).flat()
const labels = (message: MockMessage | undefined): string[] => buttons(message).map((button) => button.text)
const titles = (answer: MockInlineAnswer): string[] => answer.results.map((result) => result.title)

describe("parseInlineQuery", () => {
  it("reads the prefixes in both languages and leaves other text as a mixed search", () => {
    expect(parseInlineQuery("")).toEqual({ mode: "mixed", text: "" })
    expect(parseInlineQuery("корзина")).toEqual({ mode: "mixed", text: "корзина" })
    expect(parseInlineQuery("p cat")).toEqual({ mode: "projects", text: "cat" })
    expect(parseInlineQuery("Проект  Дом")).toEqual({ mode: "projects", text: "Дом" })
    expect(parseInlineQuery("a res")).toEqual({ mode: "agents", text: "res" })
    expect(parseInlineQuery("агент ")).toEqual({ mode: "agents", text: "" })
    expect(parseInlineQuery("t ")).toEqual({ mode: "tasks", text: "" })
    expect(parseInlineQuery("задача корз")).toEqual({ mode: "tasks", text: "корз" })
    // A word that only starts like a prefix is not one.
    expect(parseInlineQuery("paper")).toEqual({ mode: "mixed", text: "paper" })
    expect(parseInlineQuery("task")).toEqual({ mode: "mixed", text: "task" })
  })
})

describe.skipIf(SKIP)("telegram inline mode and keyboards", () => {
  let h: Harness
  beforeEach(async () => { h = await createHarness() })
  afterEach(async () => { await h.close() })

  const inline = async (userId: number, query: string, offset = ""): Promise<MockInlineAnswer> => {
    const before = h.mock.inlineAnswers.length
    h.mock.inlineQuery({ from: { id: userId }, query, offset })
    await h.mock.waitFor(() => h.mock.inlineAnswers.length > before, 4000, `answer to "${query}"`)
    return h.mock.lastInlineAnswer()!
  }

  const sayAndWait = async (userId: number, text: string, predicate: (m: MockMessage) => boolean = () => true): Promise<MockMessage> => {
    const update = h.mock.say({ chatId: userId, from: { id: userId }, text })
    return h.mock.waitForMessage(userId, (m) => m.replyTo === idOf(update) && predicate(m))
  }

  const press = async (userId: number, message: MockMessage, data: string): Promise<{ toast: string | undefined; alert: boolean | undefined }> => {
    const before = h.mock.answeredCallbacks.length
    h.mock.pressButton({ chatId: userId, from: { id: userId }, messageId: message.messageId, data })
    await h.mock.waitFor(() => h.mock.answeredCallbacks.length > before, 4000, `answer to ${data}`)
    const last = h.mock.answeredCallbacks.at(-1)!
    return { toast: last.text, alert: last.alert }
  }

  const buttonData = (message: MockMessage, text: string): string => {
    const found = buttons(message).find((button) => button.text.includes(text))
    if (!found?.callback_data) throw new Error(`no button "${text}" in ${JSON.stringify(labels(message))}`)
    return found.callback_data
  }

  const many = (count: number, prefix = "Проект"): PortProjectOverview[] => Array.from({ length: count }, (_, i) => ({ id: `p-many-${i}`, name: `${prefix} ${String(i).padStart(3, "0")}`, visibility: "normal", tasks: [] }))

  // ── inline mode ───────────────────────────────────────────────────────────

  describe("inline queries", () => {
    beforeEach(async () => {
      await h.pair(OWNER, "owner")
      await h.pair(ANNA, "member", "Анна")
      await h.pair(VIKA, "viewer", "Вика")
      h.port.projects[1]!.tasks.push({ id: "t-secret", title: "Тайный отчёт", status: "running", provider: "claude-code", model: "opus" })
      h.port.projects[0]!.tasks.push({ id: "t2", title: "Обновить каталог", status: "queued", provider: "codex", model: "gpt-5" })
    })

    it("answers a personal, short-lived list; the empty query is a mix of projects, agents and active tasks", async () => {
      const answer = await inline(OWNER, "")
      expect(answer.isPersonal).toBe(true)
      expect(answer.cacheTime).toBeLessThanOrEqual(10)
      expect(answer.results.length).toBeLessThanOrEqual(50)
      expect(answer.nextOffset).toBeUndefined()
      const kinds = answer.results.map((result) => result.id.split(":")[0])
      expect(kinds).toEqual(expect.arrayContaining(["p", "a", "t"]))
      expect(titles(answer)).toEqual(expect.arrayContaining(["▣ Catalog", "▣ Secret Lab", "● Researcher", "☰ Починить корзину", "☰ Обновить каталог"]))
      // Finished tasks are not "top": only the active ones show without a prefix.
      expect(titles(answer)).not.toContain("☰ Старое")
      // Free text filters all three kinds.
      expect(titles(await inline(OWNER, "кат"))).toEqual(["☰ Обновить каталог"])
      expect(titles(await inline(OWNER, "catalog"))).toEqual(expect.arrayContaining(["▣ Catalog", "☰ Починить корзину"]))
    })

    it("p / проект list projects, a / агент agents, t / задача tasks (active first, then recent), with status, model and project", async () => {
      expect(titles(await inline(OWNER, "p cat"))).toEqual(["▣ Catalog"])
      expect(titles(await inline(OWNER, "проект cont"))).toEqual(["▣ Contour"])
      expect(titles(await inline(OWNER, "p "))).toEqual(["▣ Catalog", "▣ Secret Lab", "▣ Contour"])
      expect(titles(await inline(OWNER, "a res"))).toEqual(["● Researcher"])
      expect(titles(await inline(OWNER, "агент "))).toEqual(["● Researcher", "● Writer"])
      const tasks = await inline(OWNER, "t ")
      expect(titles(tasks)).toEqual(["☰ Починить корзину", "☰ Обновить каталог", "☰ Тайный отчёт", "☰ Старое"])
      const first = tasks.results[0]!
      expect(first.description).toBe("идёт · claude-code · Catalog")
      expect(tasks.results[1]!.description).toBe("в очереди · gpt-5 · Catalog")
      expect(titles(await inline(OWNER, "задача корз"))).toEqual(["☰ Починить корзину"])
      expect(titles(await inline(OWNER, "t opus"))).toEqual(["☰ Тайный отчёт"])
      // The project's card carries a compact text, a link into the chat with the bot and a status button.
      const project = (await inline(OWNER, "p cat")).results[0]!
      expect(project.input_message_content.message_text).toContain("/task Catalog текст")
      expect(project.reply_markup!.inline_keyboard[0]!.map((b: any) => b.text)).toEqual(["↗ Открыть", "◉ Статус"])
      expect(project.reply_markup!.inline_keyboard[0]![0].url).toBe("https://t.me/gora_test_bot?start=p_p-catalog")
      expect(project.reply_markup!.inline_keyboard[0]![1].callback_data).toBe("ps:p-catalog")
    })

    it("answers in the owner's Gora language, whatever the asker's Telegram language is", async () => {
      h.mock.inlineQuery({ from: { id: OWNER, lang: "en" }, query: "t " })
      await h.mock.waitFor(() => h.mock.inlineAnswers.length === 1, 15000, "answer")
      expect(h.mock.lastInlineAnswer()!.results[0]!.description).toBe("идёт · claude-code · Catalog")
    })

    it("pages with next_offset, 50 a page, no repeats", async () => {
      h.port.projects = many(123)
      const one = await inline(OWNER, "p ")
      expect(one.results).toHaveLength(50)
      expect(one.nextOffset).toBe("50")
      const two = await inline(OWNER, "p ", one.nextOffset)
      expect(two.results).toHaveLength(50)
      expect(two.nextOffset).toBe("100")
      const three = await inline(OWNER, "p ", two.nextOffset)
      expect(three.results).toHaveLength(23)
      expect(three.nextOffset).toBeUndefined()
      const ids = [...one.results, ...two.results, ...three.results].map((result) => result.id)
      expect(new Set(ids).size).toBe(123)
      expect(titles(one)[0]).toBe("▣ Проект 000")
      expect(titles(three).at(-1)).toBe("▣ Проект 122")
      // A filter pages over its own matches; a garbage offset starts over.
      expect((await inline(OWNER, "p 12")).results).toHaveLength(5)
      expect((await inline(OWNER, "p ", "junk")).results).toHaveLength(50)
      expect((await inline(OWNER, "p ", "9999")).results).toHaveLength(0)
    })

    it("keeps private projects, and everything in them, from anyone but the owner", async () => {
      for (const query of ["", "p ", "t ", "secret", "тайный", "p sec", "t opus", "a "]) {
        const answer = await inline(ANNA, query)
        expect(JSON.stringify(answer), `member, "${query}"`).not.toMatch(/Secret|Тайный|p-secret|t-secret/)
      }
      expect(titles(await inline(ANNA, "p "))).toEqual(["▣ Catalog", "▣ Contour"])
      expect(titles(await inline(OWNER, "p "))).toContain("▣ Secret Lab")
      expect(titles(await inline(OWNER, "t "))).toContain("☰ Тайный отчёт")
      // A callback made up for a private project does nothing for a member either (see the stop test).
    })

    it("shows a viewer projects and tasks read-only: no agents, no command hints, no Stop", async () => {
      expect((await inline(VIKA, "a ")).results).toHaveLength(0)
      expect(titles(await inline(VIKA, ""))).not.toContain("● Researcher")
      const project = (await inline(VIKA, "p cat")).results[0]!
      expect(project.input_message_content.message_text).not.toContain("/task")
      expect(project.input_message_content.message_text).toContain("Активных задач")
      for (const result of (await inline(VIKA, "t ")).results) expect(result.reply_markup!.inline_keyboard.flat().map((b: any) => b.text)).toEqual(["◉ Статус"])
      // A member sees the agents; Stop is the owner's only.
      expect(titles(await inline(ANNA, "a "))).toEqual(["● Researcher", "● Writer"])
      expect((await inline(ANNA, "t ")).results[0]!.reply_markup!.inline_keyboard.flat().map((b: any) => b.text)).toEqual(["◉ Статус"])
      const ownerFirst = (await inline(OWNER, "t ")).results[0]!
      expect(ownerFirst.reply_markup!.inline_keyboard.flat().map((b: any) => b.text)).toEqual(["◉ Статус", "■ Стоп"])
      // A finished task has no Stop even for the owner.
      const old = (await inline(OWNER, "t старое")).results[0]!
      expect(old.reply_markup!.inline_keyboard.flat().map((b: any) => b.text)).toEqual(["◉ Статус"])
    })

    it("limits one person's queries per minute with an empty answer, and recovers", async () => {
      for (let i = 0; i < 30; i++) expect((await inline(ANNA, `p ${i}`)).cacheTime).toBeLessThanOrEqual(10)
      const limited = await inline(ANNA, "p cat")
      expect(limited.results).toHaveLength(0)
      expect((await inline(OWNER, "p cat")).results).toHaveLength(1)
      h.clock.now += 61_000
      expect((await inline(ANNA, "p cat")).results).toHaveLength(1)
    })
  })

  it("an unpaired person gets no names, only a «Подключить» button that leads to /start in the chat with the bot", async () => {
    await h.pair(OWNER, "owner")
    for (const query of ["", "p ", "catalog", "t "]) {
      const answer = await inline(STRANGER, query)
      expect(answer.results).toEqual([])
      expect(answer.isPersonal).toBe(true)
      expect(answer.button).toEqual({ text: "Подключить", start_parameter: "connect" })
      expect(JSON.stringify(answer)).not.toMatch(/Catalog|Researcher/)
    }
    h.mock.inlineQuery({ from: { id: STRANGER, lang: "en" }, query: "" })
    await h.mock.waitFor(() => h.mock.inlineAnswers.length === 5, 15000, "english answer")
    expect(h.mock.lastInlineAnswer()!.button!.text).toBe("Подключить")
    // The button opens the chat with /start connect: instructions, not a failed pairing.
    const connect = await sayAndWait(STRANGER, "/start connect")
    expect(connect.text).toContain("код сопряжения")
    expect(connect.text).not.toContain("Код не подошёл")
  })

  // ── keyboards ─────────────────────────────────────────────────────────────

  describe("/projects", () => {
    beforeEach(async () => {
      await h.pair(OWNER, "owner")
      await h.pair(ANNA, "member", "Анна")
      await h.pair(VIKA, "viewer", "Вика")
    })

    it("pages with ◀ ▶ by editing the same message, one callback answer per press", async () => {
      h.port.projects = many(8)
      const list = await sayAndWait(OWNER, "/projects")
      expect(list.text).toBe("Проекты: · стр. 1 из 2")
      expect(labels(list)).toEqual(["▣ Проект 000", "▣ Проект 001", "▣ Проект 002", "▣ Проект 003", "▣ Проект 004", "▣ Проект 005", "1/2", "▶"])
      const next = await press(OWNER, list, buttonData(list, "▶"))
      expect(next.toast).toBeUndefined()
      const second = h.mock.message(OWNER, list.messageId)!
      expect(h.mock.sent(OWNER).filter((m) => m.text.startsWith("Проекты:"))).toHaveLength(1)
      expect(second.edits.length).toBeGreaterThan(0)
      expect(second.text).toBe("Проекты: · стр. 2 из 2")
      expect(labels(second)).toEqual(["▣ Проект 006", "▣ Проект 007", "◀", "2/2"])
      await press(OWNER, second, buttonData(second, "◀"))
      expect(labels(h.mock.message(OWNER, list.messageId))).toContain("▣ Проект 000")
      expect(h.mock.answeredCallbacks).toHaveLength(2)
    })

    it("a project button opens its card; the card's buttons bind, list tasks, ask for a task text, show the status", async () => {
      const list = await sayAndWait(ANNA, "/projects")
      // A private project is not in a member's list.
      expect(labels(list)).toEqual(["▣ Catalog · 1", "▣ Contour"])
      await press(ANNA, list, buttonData(list, "Catalog"))
      const card = h.mock.message(ANNA, list.messageId)!
      expect(card.text).toBe("▣ Catalog\nАктивных задач: 1")
      expect(labels(card)).toEqual(["⚓ Привязать сюда", "☰ Задачи", "✚ Новая задача", "◉ Статус", "↩ К проектам"])

      const status = await press(ANNA, card, buttonData(card, "Статус"))
      expect(status).toEqual({ toast: "Catalog: активных задач 1, тихо", alert: true })

      await press(ANNA, card, buttonData(card, "Задачи"))
      const tasks = h.mock.message(ANNA, list.messageId)!
      expect(tasks.text).toContain("Задачи «Catalog»:")
      expect(tasks.text).toContain("1. Починить корзину — идёт")
      expect(labels(tasks)).toEqual(["◉ 1 · Статус", "↩ К проекту"])
      await press(ANNA, tasks, buttonData(tasks, "К проекту"))
      expect(h.mock.message(ANNA, list.messageId)!.text).toBe("▣ Catalog\nАктивных задач: 1")

      // «Новая задача» asks for the text with a force_reply message; the reply becomes a task of that project.
      await press(ANNA, h.mock.message(ANNA, list.messageId)!, buttonData(card, "Новая задача"))
      const prompt = h.mock.sent(ANNA).find((m) => m.forceReply)!
      expect(prompt.text).toContain("Что поручить проекту «Catalog»?")
      expect(prompt.forceReply!.placeholder).toBe("Текст задачи")
      const reply = h.mock.say({ chatId: ANNA, from: { id: ANNA, name: "Анна" }, text: "собери отчёт по продажам", replyTo: { message_id: prompt.messageId, fromBot: true, text: prompt.text } })
      await h.mock.waitForMessage(ANNA, (m) => m.replyTo === idOf(reply) && m.text.startsWith("Ответ"))
      expect(h.port.turns).toHaveLength(1)
      expect(h.port.turns[0]).toMatchObject({ target: { kind: "project", projectId: "p-catalog" } })
      expect(h.port.turns[0]!.prompt).toContain("собери отчёт по продажам")
      // The prompt is spent: a second reply is an ordinary message to the bot.
      expect(h.kv.listPrefix("telegram.reply.")).toHaveLength(0)

      // Bind here.
      await press(ANNA, card, buttonData(card, "Привязать"))
      expect(h.store.getBinding(String(ANNA))).toMatchObject({ kind: "project", targetId: "p-catalog" })
      expect(h.mock.message(ANNA, list.messageId)!.text).toContain("Привязано")
    })

    it("a viewer's card has no bind and no new-task buttons, and made-up data does nothing", async () => {
      const list = await sayAndWait(VIKA, "/projects")
      await press(VIKA, list, buttonData(list, "Catalog"))
      const card = h.mock.message(VIKA, list.messageId)!
      expect(labels(card)).toEqual(["☰ Задачи", "◉ Статус", "↩ К проектам"])
      expect((await press(VIKA, card, "pn:p-catalog")).toast).toBe("Для этого не хватает прав.")
      expect((await press(VIKA, card, "pb:p-catalog")).toast).toBe("Для этого не хватает прав.")
      expect(h.store.getBinding(String(VIKA))).toBeNull()
      expect(h.mock.sent(VIKA).some((m) => m.forceReply)).toBe(false)
    })

    it("a private project's card is the owner's: a member's made-up press gets «no such project»", async () => {
      const list = await sayAndWait(ANNA, "/projects")
      for (const data of ["pc:p-secret:0", "pb:p-secret", "pt:p-secret:0", "ps:p-secret", "pn:p-secret"]) {
        expect((await press(ANNA, list, data)).toast, data).toBe("Такого проекта больше нет.")
      }
      expect(h.store.getBinding(String(ANNA))).toBeNull()
      const ownerList = await sayAndWait(OWNER, "/projects")
      expect(labels(ownerList)).toContain("▣ Secret Lab")
    })

    it("a button of a project that is gone, an unknown button and an expired token reply gently, and the buttons stay", async () => {
      const list = await sayAndWait(OWNER, "/projects")
      expect((await press(OWNER, list, "pc:p-deleted:0")).toast).toBe("Такого проекта больше нет.")
      expect((await press(OWNER, list, "zz:1")).toast).toBe("Кнопка устарела, откройте список заново.")
      expect((await press(OWNER, list, "~neverissued")).toast).toBe("Кнопка устарела, откройте список заново.")
      expect(labels(h.mock.message(OWNER, list.messageId)).length).toBeGreaterThan(0)
      // A stranger's press is refused; nothing opens.
      expect((await press(STRANGER, list, "pc:p-catalog:0")).toast).toContain("Доступ закрыт")
    })

    it("callback_data never goes over 64 bytes: a long id travels as a token, which works and then expires", async () => {
      const longId = `project-${"x".repeat(80)}`
      h.port.projects = [{ id: longId, name: "Длинный", visibility: "normal", tasks: [{ id: `task-${"y".repeat(90)}`, title: "Длинная задача", status: "running", provider: "claude-code", model: null }] }]
      const list = await sayAndWait(OWNER, "/projects")
      await press(OWNER, list, buttonData(list, "Длинный"))
      const card = h.mock.message(OWNER, list.messageId)!
      expect(card.text).toContain("Длинный")
      await press(OWNER, card, buttonData(card, "Задачи"))
      const tasks = h.mock.message(OWNER, list.messageId)!
      for (const message of [list, h.mock.message(OWNER, list.messageId)!]) for (const button of buttons(message)) expect(Buffer.byteLength(button.callback_data ?? ""), button.text).toBeLessThanOrEqual(64)
      expect(buttonData(tasks, "Статус")).toMatch(/^~/)
      expect((await press(OWNER, tasks, buttonData(tasks, "Статус"))).toast).toContain("Длинная задача: идёт")
      const stop = buttonData(tasks, "Стоп")
      h.clock.now += 61 * 60_000
      expect((await press(OWNER, tasks, stop)).toast).toBe("Кнопка устарела, откройте список заново.")
      // Every keyboard the bot ever sent or edited obeys the limit (the mock refuses a longer one with 400).
      for (const call of h.mock.calls) for (const row of call.params.reply_markup?.inline_keyboard ?? []) for (const button of row) expect(Buffer.byteLength(button.callback_data ?? "")).toBeLessThanOrEqual(64)
    })
  })

  describe("/tasks and stopping", () => {
    beforeEach(async () => {
      await h.pair(OWNER, "owner")
      await h.pair(ANNA, "member", "Анна")
      h.port.projects[0]!.tasks.push({ id: "t2", title: "Обновить каталог", status: "queued", provider: "codex", model: "gpt-5" })
    })

    it("lists tasks with a status and a stop button each; stop asks first, «Нет» keeps the task, «Да» cancels it", async () => {
      const list = await sayAndWait(OWNER, "/tasks")
      expect(list.text).toBe("Задачи:\n1. Catalog: Починить корзину — идёт\n2. Catalog: Обновить каталог — в очереди")
      expect(labels(list)).toEqual(["◉ 1 · Статус", "■ 1 · Стоп", "◉ 2 · Статус", "■ 2 · Стоп"])
      const info = await press(OWNER, list, buttonData(list, "1 · Статус"))
      expect(info).toEqual({ toast: "Починить корзину: идёт\nидёт · claude-code · Catalog", alert: true })

      await press(OWNER, list, "tx:t1")
      const confirm = h.mock.message(OWNER, list.messageId)!
      expect(confirm.text).toBe("Остановить задачу «Починить корзину»?")
      expect(labels(confirm)).toEqual(["✓ Да, остановить", "✕ Отмена"])
      expect(h.port.cancelledTasks).toEqual([])
      await press(OWNER, confirm, buttonData(confirm, "Отмена"))
      expect(h.mock.message(OWNER, list.messageId)!.text).toBe("Не останавливаю.")
      expect(h.port.cancelledTasks).toEqual([])

      await press(OWNER, h.mock.message(OWNER, list.messageId)!, "tx:t1")
      await press(OWNER, confirm, buttonData(confirm, "Да, остановить"))
      expect(h.port.cancelledTasks).toEqual(["t1"])
      expect(h.mock.message(OWNER, list.messageId)!.text).toBe("Задача «Починить корзину» остановлена.")
      expect(h.store.lastAudit().some((row) => row.action === "stop.task" && row.target === "t1" && row.ok)).toBe(true)

      // The task is not running any more: the old «Да» is stale and says so, nothing is cancelled twice.
      expect((await press(OWNER, confirm, "ty:t1")).toast).toBe("Задача уже не выполняется.")
      expect((await press(OWNER, confirm, "tx:t1")).toast).toBe("Задача уже не выполняется.")
      expect(h.port.cancelledTasks).toEqual(["t1"])
      expect((await press(OWNER, confirm, "ty:t-gone")).toast).toBe("Такой задачи больше нет.")
    })

    it("a member sees no stop buttons and a made-up stop is refused, whether first or confirmed", async () => {
      const list = await sayAndWait(ANNA, "/tasks")
      expect(labels(list)).toEqual(["◉ 1 · Статус", "◉ 2 · Статус"])
      for (const data of ["tx:t1", "ty:t1", "tn:t1"]) expect((await press(ANNA, list, data)).toast, data).toBe("Остановить задачу может владелец.")
      expect(h.port.cancelledTasks).toEqual([])
      expect(h.store.lastAudit().filter((row) => row.action === "refused.stopTask")).toHaveLength(3)
    })

    it("a member cannot stop or even read a private project's task by a made-up press", async () => {
      h.port.projects[1]!.tasks.push({ id: "t-secret", title: "Тайный отчёт", status: "running", provider: "claude-code", model: null })
      const list = await sayAndWait(ANNA, "/tasks")
      expect(list.text).not.toContain("Тайный")
      expect((await press(ANNA, list, "ts:t-secret")).toast).toBe("Такой задачи больше нет.")
      const ownerList = await sayAndWait(OWNER, "/tasks")
      expect((await press(OWNER, ownerList, "ty:t-secret")).toast).toBeUndefined()
      expect(h.port.cancelledTasks).toEqual(["t-secret"])
    })

    it("pages a long task list in place", async () => {
      h.port.projects[0]!.tasks = Array.from({ length: 12 }, (_, i) => ({ id: `tt${i}`, title: `Задача ${i + 1}`, status: "running", provider: null, model: null }))
      const list = await sayAndWait(OWNER, "/tasks")
      expect(list.text.split("\n")[0]).toBe("Задачи: · стр. 1 из 3")
      expect(labels(list).slice(-2)).toEqual(["1/3", "▶"])
      await press(OWNER, list, buttonData(list, "▶"))
      const second = h.mock.message(OWNER, list.messageId)!
      expect(second.text).toContain("6. Catalog")
      expect(labels(second).slice(-3)).toEqual(["◀", "2/3", "▶"])
      await press(OWNER, second, "tp:2")
      expect(h.mock.message(OWNER, list.messageId)!.text).toContain("11. Catalog")
      expect(labels(h.mock.message(OWNER, list.messageId)).slice(-2)).toEqual(["◀", "3/3"])
    })
  })

  describe("/agent without text", () => {
    it("shows an agent picker; a pick asks for the question with force_reply and the reply goes to that agent", async () => {
      await h.pair(OWNER, "owner")
      await h.pair(VIKA, "viewer", "Вика")
      const picker = await sayAndWait(OWNER, "/agent")
      expect(picker.text).toBe("Кого спросить?")
      expect(labels(picker)).toEqual(["● Researcher", "● Writer"])
      await press(OWNER, picker, buttonData(picker, "Writer"))
      const prompt = h.mock.sent(OWNER).find((m) => m.forceReply)!
      expect(prompt.text).toBe("Что спросить у «Writer»? Ответьте на это сообщение текстом.")
      const reply = h.mock.say({ chatId: OWNER, from: { id: OWNER }, text: "набросай письмо", replyTo: { message_id: prompt.messageId, fromBot: true, text: prompt.text } })
      await h.mock.waitForMessage(OWNER, (m) => m.replyTo === idOf(reply) && m.text.startsWith("Ответ"))
      expect(h.port.turns[0]).toMatchObject({ target: { kind: "agent", targetId: "writer" } })
      expect(h.port.turns[0]!.prompt).toContain("набросай письмо")
      // A viewer may not use agents: no picker.
      const refused = await sayAndWait(VIKA, "/agent")
      expect(refused.text).toBe("Для этого не хватает прав.")
      expect((await press(VIKA, picker, "ag:writer")).toast).toBe("Для этого не хватает прав.")
      // Somebody else's prompt is not theirs to answer.
      const other = h.mock.say({ chatId: VIKA, from: { id: VIKA }, text: "привет", replyTo: { message_id: prompt.messageId, fromBot: true, text: prompt.text } })
      await new Promise((resolve) => setTimeout(resolve, 80))
      expect(h.port.turns).toHaveLength(1)
      expect(idOf(other)).toBeGreaterThan(0)
    })
  })

  describe("buttons under an inline result", () => {
    it("Status pops up the task, Stop asks and then cancels by editing the inline message; a member cannot", async () => {
      await h.pair(OWNER, "owner")
      await h.pair(ANNA, "member", "Анна")
      const answered = async (user: number, data: string) => {
        const before = h.mock.answeredCallbacks.length
        h.mock.pressInlineButton({ from: { id: user }, inlineMessageId: "inl-1", data })
        await h.mock.waitFor(() => h.mock.answeredCallbacks.length > before, 4000, data)
        return h.mock.answeredCallbacks.at(-1)!
      }
      expect(await answered(OWNER, "ts:t1")).toMatchObject({ text: "Починить корзину: идёт\nидёт · claude-code · Catalog", alert: true })
      expect(await answered(OWNER, "ps:p-catalog")).toMatchObject({ alert: true })
      await answered(OWNER, "tx:t1")
      expect(h.mock.inlineEdits.at(-1)).toMatchObject({ inlineMessageId: "inl-1", text: "Остановить задачу «Починить корзину»?" })
      expect(h.mock.inlineEdits.at(-1)!.keyboard!.flat().map((b: any) => b.callback_data)).toEqual(["ty:t1", "tn:t1"])
      await answered(OWNER, "ty:t1")
      expect(h.port.cancelledTasks).toEqual(["t1"])
      expect(h.mock.inlineEdits.at(-1)!.text).toBe("Задача «Починить корзину» остановлена.")
      // A member: status yes, stop no. Buttons that need a chat explain themselves.
      expect((await answered(ANNA, "tx:t2")).text).toBe("Остановить задачу может владелец.")
      expect((await answered(ANNA, "pb:p-catalog")).text).toContain("Откройте проект в чате с ботом")
      expect(h.store.getBinding("inline:2002")).toBeNull()
    })
  })

  describe("the deep link of «Открыть»", () => {
    it("/start p_<id> opens the project card, a_<slug> asks an agent, t_<id> shows a task; made-up ids get «no such»", async () => {
      await h.pair(ANNA, "member", "Анна")
      const card = await sayAndWait(ANNA, "/start p_p-catalog")
      expect(card.text).toBe("▣ Catalog\nАктивных задач: 1")
      expect(labels(card)).toContain("⚓ Привязать сюда")
      const secret = await sayAndWait(ANNA, "/start p_p-secret")
      expect(secret.text).toBe("Такого проекта больше нет.")
      h.mock.say({ chatId: ANNA, from: { id: ANNA }, text: "/start a_researcher" })
      const agent = await h.mock.waitForMessage(ANNA, (m) => m.forceReply !== undefined)
      expect(agent.text).toContain("«Researcher»")
      const task = await sayAndWait(ANNA, "/start t_t1")
      expect(labels(task)).toEqual(["◉ 1 · Статус"])
      expect((await sayAndWait(ANNA, "/start a_nobody")).text).toBe("Не нашёл такого агента.")
    })
  })

  describe("the menu and the rules", () => {
    it("registers a short menu in the owner's UI language", () => {
      const ru = h.mock.commands.find((entry) => entry.language === undefined)!.commands
      expect(h.mock.commands.find((entry) => entry.language === "ru")!.commands).toEqual(ru)
      expect(ru.map((c) => c.command)).toEqual(["projects", "task", "status", "stop", "new", "help", "business"])
      expect(ru.find((c) => c.command === "projects")!.description).toBe("Проекты")
    })

    it("asks Telegram for inline queries and uses no Mini App anywhere", async () => {
      await h.pair(OWNER, "owner")
      await sayAndWait(OWNER, "/projects")
      await sayAndWait(OWNER, "/tasks")
      await sayAndWait(OWNER, "/agent")
      await inline(OWNER, "")
      for (const call of h.mock.calls.filter((c) => c.method === "getUpdates")) expect(call.params.allowed_updates).toContain("inline_query")
      expect(JSON.stringify(h.mock.calls)).not.toMatch(/web_app|login_url/)
    })

    it("rate limits button presses per person", async () => {
      await h.pair(OWNER, "owner")
      const list = await sayAndWait(OWNER, "/projects")
      for (let i = 0; i < 40; i++) await press(OWNER, list, "pp:0")
      expect((await press(OWNER, list, "pp:0")).toast).toBe("Слишком часто. Подождите.")
    })
  })
})
