/** StreamView: edits are coalesced (no backlog behind a slow chat) and a failed final edit still delivers the answer. */
import { describe, expect, it, vi } from "vitest"
import { TelegramApiError } from "../api"
import { StreamView } from "../stream"

const place = { chatId: 1, messageId: 10, replyTo: 5, threadId: null }

function fakeSender(options: { editGate?: Promise<void>; failEditMarkdown?: boolean } = {}) {
  const edits: string[] = []
  const sent: string[] = []
  let gateUsed = false
  const sender = {
    edit: async (_chatId: number, _messageId: number, html: string) => {
      edits.push(html)
      if (options.editGate && !gateUsed) { gateUsed = true; await options.editGate }
    },
    editMarkdown: async (_chatId: number, _messageId: number, markdown: string) => {
      if (options.failEditMarkdown) throw new Error("telegram is down")
      edits.push(`final:${markdown}`)
      return [] as string[]
    },
    sendMarkdown: async (_place: unknown, markdown: string) => { sent.push(markdown); return [] },
  }
  return { sender: sender as never, edits, sent }
}

describe("StreamView", () => {
  it("keeps at most one edit waiting behind the one in flight: stale text is never sent", async () => {
    let open!: () => void
    const gate = new Promise<void>((resolve) => { open = resolve })
    const { sender, edits } = fakeSender({ editGate: gate })
    let now = 0
    const view = new StreamView({ sender, place, intervalMs: 0, now: () => now++, describeStep: (name) => ({ icon: "🛠", label: name }) })
    // The first edit hangs (a 429 sleep); thirty more ticks arrive meanwhile.
    for (let i = 0; i < 30; i++) view.text(`слово${i} `)
    expect(edits).toHaveLength(1)
    open()
    await view.finish("итог", "пусто")
    // The first edit, at most one coalesced edit with the newest text, then the final one.
    expect(edits.length).toBeLessThanOrEqual(3)
    expect(edits.at(-1)).toBe("final:итог")
    expect(edits.some((edit) => edit.includes("слово5 "))).toBe(false)
  })

  it("when the final edit fails, the answer is sent as a new message", async () => {
    const { sender, sent } = fakeSender({ failEditMarkdown: true })
    const view = new StreamView({ sender, place, intervalMs: 0, describeStep: (name) => ({ icon: "🛠", label: name }) })
    await view.finish("готовый ответ", "пусто")
    expect(sent).toEqual(["готовый ответ"])
  })

  it("abort() stops further edits and a queued one", async () => {
    const { sender, edits } = fakeSender()
    let now = 0
    const view = new StreamView({ sender, place, intervalMs: 1000, now: () => now, describeStep: (name) => ({ icon: "🛠", label: name }) })
    view.text("раз")
    now = 10
    view.text(" два")
    view.abort()
    view.text(" три")
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(edits.length).toBeLessThanOrEqual(1)
    expect(edits.some((edit) => edit.includes("три"))).toBe(false)
  })

  describe("live generation", () => {
    function liveSender(options: { failDraft?: boolean | "empty" } = {}) {
      const log: string[] = []
      const sender = {
        draft: async (_place: unknown, _id: number, html: string) => {
          if (options.failDraft === "empty") { if (!html) throw new TelegramApiError(400, "Bad Request: text is empty") }
          else if (options.failDraft) throw new TelegramApiError(404, "Not Found")
          log.push(`draft:${html}`)
        },
        sendHtml: async (_place: unknown, html: string) => { log.push(`send:${html}`); return { message_id: 77 } },
        edit: async (_chat: number, id: number, html: string) => { log.push(`edit${id}:${html}`) },
        editMarkdown: async (_chat: number, id: number, markdown: string) => { log.push(`final${id}:${markdown}`); return [] as string[] },
        sendMarkdown: async (_place: unknown, markdown: string) => { log.push(`sendfinal:${markdown}`); return [] },
      }
      return { sender: sender as never, log }
    }
    const step = (name: string) => ({ icon: "🛠", label: name })

    it("never creates a message before there is something to show, then sends the first words and edits it", async () => {
      const { sender, log } = liveSender()
      const created: number[] = []
      const view = new StreamView({ sender, place: { chatId: 5 }, intervalMs: 0, describeStep: step, onMessage: (id) => created.push(id) })
      await new Promise((r) => setTimeout(r, 5))
      expect(log).toEqual([])
      view.text("Привет")
      await new Promise((r) => setTimeout(r, 5))
      view.text(", мир")
      await new Promise((r) => setTimeout(r, 5))
      expect(log[0]).toBe("send:Привет")
      expect(created).toEqual([77])
      expect(log.at(-1)).toBe("edit77:Привет, мир")
      expect(log.some((entry) => /^(send|edit\d*):…?$/.test(entry))).toBe(false)
    })

    it("in a private chat the answer streams as a draft, starting with an empty (thinking) draft, and ends as one real message", async () => {
      const { sender, log } = liveSender()
      const view = new StreamView({ sender, place: { chatId: 5, replyTo: 3 }, draft: true, draftIntervalMs: 0, intervalMs: 0, describeStep: step })
      await new Promise((r) => setTimeout(r, 5))
      expect(log).toEqual(["draft:"])
      view.tool("Bash"); view.text("часть")
      await new Promise((r) => setTimeout(r, 5))
      expect(log.at(-1)).toBe("draft:<blockquote>🛠 Bash</blockquote>\nчасть")
      await view.finish("готово", "пусто")
      expect(log.at(-1)).toBe("sendfinal:готово")
      expect(log.some((entry) => entry.startsWith("send:") || entry.startsWith("edit"))).toBe(false)
    })

    it("falls back to a real message when Telegram refuses drafts, and reports it", async () => {
      const { sender, log } = liveSender({ failDraft: true })
      const failures: unknown[] = []
      const view = new StreamView({ sender, place: { chatId: 5 }, draft: true, draftIntervalMs: 0, intervalMs: 0, describeStep: step, onDraftFailed: (e) => failures.push(e) })
      await new Promise((r) => setTimeout(r, 5))
      view.text("слова")
      await new Promise((r) => setTimeout(r, 10))
      expect(failures.length).toBeGreaterThan(0)
      expect(log[0]).toBe("send:слова")
    })

    it("the empty «thinking» draft failing is not reported as a draft failure (per view only)", async () => {
      const { sender, log } = liveSender({ failDraft: "empty" })
      const failures: unknown[] = []
      const view = new StreamView({ sender, place: { chatId: 5 }, draft: true, draftIntervalMs: 0, intervalMs: 0, describeStep: step, onDraftFailed: (e) => failures.push(e) })
      await new Promise((r) => setTimeout(r, 5))
      view.text("слова")
      await new Promise((r) => setTimeout(r, 10))
      expect(failures).toEqual([])
      expect(log[0]).toBe("send:слова")
    })

    it("a rate-limited or broken draft only skips that tick: it does not switch drafts off or send a message", async () => {
      const log: string[] = []
      const sender = {
        draft: async () => { throw new TelegramApiError(429, "Too Many Requests", 60) },
        sendHtml: async (_p: unknown, html: string) => { log.push(`send:${html}`); return { message_id: 1 } },
        sendMarkdown: async (_p: unknown, md: string) => { log.push(`final:${md}`); return [] },
      } as never
      const failures: unknown[] = []
      const view = new StreamView({ sender, place: { chatId: 5 }, draft: true, draftIntervalMs: 0, intervalMs: 0, describeStep: step, onDraftFailed: (e) => failures.push(e) })
      view.text("слова")
      await new Promise((r) => setTimeout(r, 10))
      await view.finish("итог", "пусто")
      expect(failures).toEqual([])
      expect(log).toEqual(["final:итог"])
    })

    it("keeps updating when the live text is HTML-heavy (entities push it over 4096 characters)", async () => {
      const { sender, log } = liveSender()
      const view = new StreamView({ sender, place: { chatId: 5, messageId: 9 }, intervalMs: 0, describeStep: step })
      view.text("<&>".repeat(1000))
      await new Promise((r) => setTimeout(r, 5))
      view.text(" конец")
      await new Promise((r) => setTimeout(r, 5))
      expect(log.length).toBeGreaterThanOrEqual(2)
      for (const entry of log) expect(entry.replace(/^edit9:/, "").length).toBeLessThanOrEqual(4096)
    })

    it("never cuts an emoji in half when it shows the tail of a long answer", async () => {
      const { sender, log } = liveSender()
      const view = new StreamView({ sender, place: { chatId: 5, messageId: 9 }, intervalMs: 0, liveTail: 11, describeStep: step })
      view.text("a".repeat(5) + "😀".repeat(8))
      await new Promise((r) => setTimeout(r, 5))
      expect(log.at(-1)!).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/)
    })

    it("a tool that describeStep drops (null) adds no step", async () => {
      const { sender, log } = liveSender()
      const view = new StreamView({ sender, place: { chatId: 5, messageId: 9 }, intervalMs: 0, describeStep: (name) => (name === "ToolSearch" ? null : step(name)) })
      view.tool("ToolSearch"); view.text("текст")
      await new Promise((r) => setTimeout(r, 5))
      expect(view.stepCount).toBe(0)
      expect(log.at(-1)).toBe("edit9:текст")
    })

    it("lists steps as one compact block (latest few, repeats folded) and leaves a one-line summary under the answer", async () => {
      const { sender, log } = liveSender()
      const view = new StreamView({ sender, place: { chatId: 5, messageId: 9 }, intervalMs: 0, visibleSteps: 3, describeStep: step, earlier: (n) => `ещё ${n} раньше`, summary: (n) => `${n} шагов` })
      for (const name of ["a", "b", "b", "b", "c", "d"]) view.tool(name)
      await new Promise((r) => setTimeout(r, 5))
      expect(log.at(-1)).toBe("edit9:<blockquote><i>ещё 1 раньше</i>\n🛠 b ×3\n🛠 c\n🛠 d</blockquote>")
      await view.finish("итог", "пусто")
      expect(log.at(-1)).toBe("final9:итог\n\n_6 шагов_")
    })

    it("keeps the typing action alive while the run lasts and stops it when it ends or aborts", async () => {
      vi.useFakeTimers()
      try {
        const { sender } = liveSender()
        let pings = 0
        const view = new StreamView({ sender, place: { chatId: 5 }, intervalMs: 0, describeStep: step, typing: async () => { pings += 1 }, typingEveryMs: 4000 })
        expect(pings).toBe(1)
        await vi.advanceTimersByTimeAsync(12_000)
        expect(pings).toBe(4)
        await view.finish("ok", "пусто")
        await vi.advanceTimersByTimeAsync(20_000)
        expect(pings).toBe(4)
        const second = new StreamView({ sender, place: { chatId: 5 }, intervalMs: 0, describeStep: step, typing: async () => { pings += 1 }, typingEveryMs: 4000 })
        second.abort()
        await vi.advanceTimersByTimeAsync(20_000)
        expect(pings).toBe(5)
      } finally { vi.useRealTimers() }
    })
  })
})
