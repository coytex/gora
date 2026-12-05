/** Markdown to Telegram HTML, the 4096 split with fences, and the streaming throttle. */
import { describe, expect, it, vi } from "vitest"
import { htmlError } from "./mock-bot-api"
import { markdownToTelegramHtml, plainText, renderForTelegram, splitMarkdown, TELEGRAM_MESSAGE_LIMIT } from "../render"
import { StreamView } from "../stream"

describe("markdownToTelegramHtml", () => {
  it("escapes HTML and renders the supported marks", () => {
    const html = markdownToTelegramHtml("**Жирный** и *курсив*, `a < b && c`, ~~старое~~ <script>alert(1)</script> [сайт](https://example.com/?a=1&b=2)")
    expect(html).toBe("<b>Жирный</b> и <i>курсив</i>, <code>a &lt; b &amp;&amp; c</code>, <s>старое</s> &lt;script&gt;alert(1)&lt;/script&gt; <a href=\"https://example.com/?a=1&amp;b=2\">сайт</a>")
    expect(htmlError(html)).toBeNull()
  })

  it("does not turn unsafe links into links, and drops the asset links of files that go out as documents", () => {
    expect(markdownToTelegramHtml("[x](javascript:alert(1))")).toBe("[x](javascript:alert(1))")
    expect(markdownToTelegramHtml("Готово: [отчёт](gora-asset://abc123) ![схема](gora-asset://def456)")).toBe("Готово: [отчёт] [схема]")
    expect(plainText("см. [отчёт](gora-asset://abc123)")).toBe("см. отчёт")
  })

  it("renders headings, lists, quotes and fenced code", () => {
    const html = markdownToTelegramHtml("# Итог\n- один\n- два\n> цитата\n\n```ts\nconst a = 1 < 2\n```\nконец")
    expect(html).toBe("<b>Итог</b>\n• один\n• два\n<blockquote>цитата</blockquote>\n\n<pre><code class=\"language-ts\">const a = 1 &lt; 2</code></pre>\nконец")
    expect(htmlError(html)).toBeNull()
  })

  it("never leaves a tag open, whatever the input", () => {
    for (const source of ["**не закрыто", "```\nнет конца", "_a *b_ c*", "`", "* * *", "<b>raw</b>", "> > вложенная\n> цитата"]) expect(htmlError(markdownToTelegramHtml(source)), source).toBeNull()
  })
})

describe("splitMarkdown", () => {
  const paragraph = (n: number) => `Абзац ${n}: ${"слово ".repeat(150).trim()}.`
  it("returns short text whole and nothing for blank text", () => {
    expect(splitMarkdown("коротко")).toEqual(["коротко"])
    expect(splitMarkdown("  \n ")).toEqual([])
  })

  it("splits long text on paragraph boundaries, each chunk's HTML within the limit", () => {
    const text = Array.from({ length: 20 }, (_, i) => paragraph(i)).join("\n\n")
    const chunks = splitMarkdown(text)
    expect(chunks.length).toBeGreaterThan(2)
    for (const chunk of chunks) expect(markdownToTelegramHtml(chunk).length).toBeLessThanOrEqual(TELEGRAM_MESSAGE_LIMIT)
    expect(chunks.join("\n\n")).toBe(text)
  })

  it("closes a code fence at the end of a chunk and reopens it in the next, with the language", () => {
    const lines = Array.from({ length: 700 }, (_, i) => `line ${i} <tag> & more`)
    const chunks = splitMarkdown(`Вот код:\n\n\`\`\`ts\n${lines.join("\n")}\n\`\`\`\n\nИтог.`)
    expect(chunks.length).toBeGreaterThan(2)
    const rendered = chunks.map((c) => markdownToTelegramHtml(c))
    for (const html of rendered) { expect(htmlError(html)).toBeNull(); expect(html.length).toBeLessThanOrEqual(TELEGRAM_MESSAGE_LIMIT) }
    const code = rendered.filter((html) => html.includes("<pre>"))
    expect(code.length).toBeGreaterThanOrEqual(2)
    expect(code.every((html) => html.includes("language-ts"))).toBe(true)
    // Nothing lost: every line is in exactly one chunk, in order.
    const all = chunks.join("\n").split("\n").filter((l) => l.startsWith("line "))
    expect(all).toEqual(lines)
  })

  it("cuts a single line longer than a message by words, then hard", () => {
    const chunks = splitMarkdown("слово ".repeat(2000))
    expect(chunks.length).toBeGreaterThan(2)
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(TELEGRAM_MESSAGE_LIMIT)
    const hard = splitMarkdown("x".repeat(10_000))
    expect(hard.map((c) => c.length).reduce((a, b) => a + b, 0)).toBe(10_000)
  })

  it("gives HTML and a plain fallback for each chunk", () => {
    const [chunk] = renderForTelegram("**a** [f](gora-asset://zz11)")
    expect(chunk).toEqual({ html: "<b>a</b> [f]", plain: "**a** f" })
  })
})

describe("StreamView throttle", () => {
  const fake = () => {
    const edits: string[] = []
    const sender = { edit: vi.fn(async (_c: number, _m: number, html: string) => { edits.push(html) }), editMarkdown: vi.fn(async () => [] as string[]), sendMarkdown: vi.fn(async () => []) }
    return { sender, edits }
  }

  it("edits at most once per interval and never with the same text twice", async () => {
    vi.useFakeTimers()
    try {
      let clock = 0
      const { sender, edits } = fake()
      const view = new StreamView({ sender: sender as never, place: { chatId: 1, messageId: 2 }, now: () => clock, intervalMs: 1500, describeStep: (name) => ({ icon: "🛠", label: name }) })
      view.text("a"); await vi.advanceTimersByTimeAsync(0)
      expect(edits).toEqual(["a"])
      for (const piece of ["b", "c", "d"]) { clock += 100; view.text(piece) }
      await vi.advanceTimersByTimeAsync(100)
      expect(edits).toEqual(["a"])
      clock += 1500; await vi.advanceTimersByTimeAsync(1500)
      expect(edits).toEqual(["a", "abcd"])
      // Same text again: no edit.
      clock += 3000; await vi.advanceTimersByTimeAsync(3000)
      view.tool("Edit"); clock += 2000; await vi.advanceTimersByTimeAsync(2000)
      expect(edits.at(-1)).toBe("<blockquote>🛠 Edit</blockquote>\nabcd")
      expect(sender.edit).toHaveBeenCalledTimes(3)
    } finally { vi.useRealTimers() }
  })

  it("the final answer is the last block with text; the whole last block replaces the progress view", async () => {
    const { sender } = fake()
    const view = new StreamView({ sender: sender as never, place: { chatId: 1, messageId: 2, replyTo: 9 }, intervalMs: 1_000_000, describeStep: (name) => ({ icon: "🛠", label: name }) })
    view.text("Сначала посмотрю."); view.breakBlock(); view.tool("Read"); view.text("Итог: всё хорошо."); view.breakBlock()
    expect(view.finalText).toBe("Итог: всё хорошо.")
    expect(view.allText).toBe("Сначала посмотрю.\n\nИтог: всё хорошо.")
    await view.finish(view.finalText, "пусто")
    expect(sender.editMarkdown).toHaveBeenCalledWith(1, 2, "Итог: всё хорошо.")
    await view.finish("", "пусто")
    expect(sender.editMarkdown).toHaveBeenLastCalledWith(1, 2, "пусто")
  })
})

describe("tables", () => {
  const table = "| Проект | Задача | Статус |\n|---|---|---|\n| Catalog | Корзина | идёт |\n| Contour | Оплата | готово |"
  it("become one bullet per row (header dropped for up to three columns), never raw pipes", () => {
    const html = markdownToTelegramHtml(`Сейчас:\n\n${table}\n\nВсё.`)
    expect(html).toContain("• <b>Catalog</b> — Корзина · идёт")
    expect(html).toContain("• <b>Contour</b> — Оплата · готово")
    expect(html).not.toMatch(/\||---|Проект/)
    expect(html).toContain("Всё.")
  })
  it("keep the header as a bold line with more than three columns, and leave code fences alone", () => {
    const wide = "| a | b | c | d |\n|---|---|---|---|\n| 1 | 2 | 3 | 4 |"
    expect(markdownToTelegramHtml(wide)).toBe("<b>a · b · c · d</b>\n• <b>1</b> — 2 · 3 · 4")
    const fenced = "```\n| a | b |\n|---|---|\n| 1 | 2 |\n```"
    expect(markdownToTelegramHtml(fenced)).toContain("|---|---|")
    expect(splitMarkdown(table).join("\n")).not.toContain("|---|")
  })
})
