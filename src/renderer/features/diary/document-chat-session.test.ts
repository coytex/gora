import { describe, expect, it } from "vitest"
import type { ChatTransport, UIMessage, UIMessageChunk } from "ai"
import type { DocumentContext } from "../../../shared/document-context"
import { DocumentChatSessions, readComposerDraft, snapshotKey, writeComposerDraft } from "./document-chat-session"

function reply(text: string): ChatTransport<UIMessage> {
  return {
    async sendMessages() {
      return new ReadableStream<UIMessageChunk>({ start(controller) {
        for (const chunk of [
          { type: "start", messageId: crypto.randomUUID() }, { type: "text-start", id: "text" },
          { type: "text-delta", id: "text", delta: text }, { type: "text-end", id: "text" }, { type: "finish" },
        ] as UIMessageChunk[]) controller.enqueue(chunk)
        controller.close()
      } })
    },
    async reconnectToStream() { return null },
  }
}

describe("document conversation session", () => {
  const context: DocumentContext = { requestId: "fresh-request", spaceId: "space", entryId: "open-page", title: "Открытая запись", path: "", revision: 7, markdown: "Свежий текст записи", selection: null }
  const history: UIMessage[] = [
    { id: "question", role: "user", parts: [{ type: "text", text: "Организуй мои заметки" }] },
    { id: "answer", role: "assistant", parts: [{ type: "text", text: "Создана папка Идеи" }], metadata: { provider: "codex", sessionId: "codex-session" } },
  ]

  it("resends a recovered failed draft against the same user message instead of adding repeated bubbles", async () => {
    const session = new DocumentChatSessions().get("profile:rejected", "rejected", [])
    const draft = { text: "Перепиши запись", mentions: [{ id: "note", title: "Запись" }] }
    session.transport = { async sendMessages() { throw new Error("Selection is outside the document snapshot") }, async reconnectToStream() { return null } }
    for (let attempt = 0; attempt < 5; attempt++) {
      await session.sendDraft(draft)
      expect(session.chat.messages.filter(message => message.role === "user")).toHaveLength(1)
      expect(session.lastDraft).toEqual(draft)
      expect(session.canRetryDraft(draft)).toBe(true)
    }
    const failedId = session.chat.messages[0].id
    session.transport = reply("Готово")
    await session.sendDraft(draft)
    expect(session.chat.messages[0].id).toBe(failedId)
    expect(session.retryMessageId).toBeNull()
    // A deliberate identical request after a successful turn is a new message.
    await session.sendDraft(draft)
    expect(session.chat.messages.filter(message => message.role === "user")).toHaveLength(2)
  })

  it("keeps an edited failed draft as a new request instead of deduplicating by text globally", async () => {
    const session = new DocumentChatSessions().get("profile:edited", "edited", [])
    session.transport = { async sendMessages() { throw new Error("offline") }, async reconnectToStream() { return null } }
    await session.sendDraft({ text: "Запрос", mentions: [] })
    expect(session.canRetryDraft({ text: "Запрос", mentions: [{ id: "other", title: "Другая запись" }] })).toBe(false)
    await session.sendDraft({ text: "Уточнённый запрос", mentions: [] })
    expect(session.chat.messages.filter(message => message.role === "user")).toHaveLength(2)
  })

  it("keeps a synchronous turn lock between preparation and SDK submission", () => {
    const session = new DocumentChatSessions().get("profile:rapid", "rapid", [])
    const token = session.tryBeginTurn()
    expect(token).not.toBeNull()
    session.setPreparing(false)
    expect(session.active).toBe(true)
    expect(session.tryBeginTurn()).toBeNull()
    session.finishTurn(token!)
    expect(session.active).toBe(false)
    expect(session.tryBeginTurn()).not.toBeNull()
  })

  it("refreshes retries without changing operation identity or the originally targeted record", () => {
    const session = new DocumentChatSessions().get("profile:context-retry", "context-retry", [])
    session.prepareProviderTurn({ ...context, selection: { from: 1, to: 999 } }, () => {})
    session.prepareRetryTurn({ ...context, requestId: "new-id", revision: 8, markdown: "Обновлённый текст", selection: null }, () => {})
    expect(session.context).toMatchObject({ requestId: "fresh-request", entryId: "open-page", revision: 8, markdown: "Обновлённый текст", selection: null })
    session.prepareRetryTurn({ ...context, requestId: "another-id", spaceId: "other-space", entryId: "other-page", markdown: "Чужая запись" }, () => {})
    expect(session.context).toMatchObject({ requestId: "fresh-request", spaceId: "space", entryId: "open-page", revision: 8, markdown: "Обновлённый текст", selection: null })
  })

  it("keeps a failed turn retryable when storage replaces its optimistic user UUID", async () => {
    const session = new DocumentChatSessions().get("profile:persisted-retry", "persisted-retry", structuredClone(history))
    const draft = { text: "Не терять запрос", mentions: [] }
    session.transport = { async sendMessages() { throw new Error("network lost") }, async reconnectToStream() { return null } }
    await session.sendDraft(draft)
    const saved = structuredClone(session.chat.messages)
    saved.at(-1)!.id = "backend-user-uuid"
    session.receive(saved)
    expect(session.retryMessageId).toBe("backend-user-uuid")
    expect(session.canRetryDraft(draft)).toBe(true)
    session.transport = reply("Ответ")
    await session.sendDraft(draft)
    expect(session.chat.messages.filter(message => message.role === "user")).toHaveLength(2)
    expect(session.chat.messages[2].id).toBe("backend-user-uuid")
  })

  it("does not transfer a failed turn identity to a different persisted request", async () => {
    const session = new DocumentChatSessions().get("profile:unrelated", "unrelated", [])
    session.transport = { async sendMessages() { throw new Error("offline") }, async reconnectToStream() { return null } }
    await session.sendDraft({ text: "Мой запрос", mentions: [] })
    session.receive([{ id: "different-request", role: "user", parts: [{ type: "text", text: "Другой запрос" }] }])
    expect(session.retryMessageId).toBeNull()
  })

  it("switches an existing conversation to Kimi while preserving history, draft and fresh page context", async () => {
    const session = new DocumentChatSessions().get("profile:existing", "existing", structuredClone(history))
    const originalChat = session.chat
    session.lastDraft = { text: "Продолжай", mentions: [{ id: "note", title: "Идеи" }] }
    expect(session.selectProvider("codex")).toBe(true)
    expect(session.selectProvider("kimi")).toBe(true)
    expect(session.needsProviderHandoff).toBe(true)
    let resets = 0
    session.prepareProviderTurn(context, () => { resets++ })
    expect(resets).toBe(1)
    expect(session.context).toEqual({ ...context, includeConversationHistory: true })
    expect(session.chat).toBe(originalChat)
    expect(session.chat.messages).toEqual(history)
    expect(session.lastDraft.text).toBe("Продолжай")
    session.transport = reply("Ответ Kimi с контекстом")
    await session.chat.sendMessage({ text: "Продолжай" })
    expect(session.chat.messages.slice(0, 2)).toEqual(history)
    expect(session.chat.messages.at(-1)?.parts).toContainEqual(expect.objectContaining({ text: "Ответ Kimi с контекстом" }))
    expect(session.needsProviderHandoff).toBe(false)
    // A stale persisted transcript must not re-arm a completed handoff on rerender.
    session.selectProvider("kimi", "codex")
    expect(session.needsProviderHandoff).toBe(false)
    session.prepareProviderTurn({ ...context, requestId: "following-request" }, () => { resets++ })
    expect(session.context?.includeConversationHistory).toBeUndefined()
    expect(resets).toBe(1)
    expect(session.selectProvider("codex")).toBe(true)
    expect(session.needsProviderHandoff).toBe(true)
  })

  it("retains provider handoff after failure and starts a fresh session again on retry", async () => {
    const session = new DocumentChatSessions().get("profile:retry", "retry", structuredClone(history))
    // A persisted provider override may differ from the transcript after a remount.
    session.selectProvider("kimi", "codex")
    let resets = 0
    session.prepareProviderTurn(context, () => { resets++ })
    session.transport = { async sendMessages() { throw new Error("Kimi unavailable") }, async reconnectToStream() { return null } }
    await session.chat.sendMessage({ text: "Продолжай" })
    expect(session.needsProviderHandoff).toBe(true)
    session.prepareProviderTurn({ ...context, revision: 8 }, () => { resets++ })
    expect(session.context?.includeConversationHistory).toBe(true)
    expect(session.context?.revision).toBe(8)
    expect(resets).toBe(2)
    session.transport = reply("Продолжаю")
    await session.chat.regenerate()
    expect(session.needsProviderHandoff).toBe(false)
    expect(session.chat.messages.filter(message => message.role === "user")).toHaveLength(2)
  })

  it("rejects provider switches while a turn is being prepared or streamed", async () => {
    const session = new DocumentChatSessions().get("profile:busy", "busy", structuredClone(history))
    session.selectProvider("codex")
    const token = session.beginTurn()
    expect(session.selectProvider("kimi")).toBe(false)
    expect(session.needsProviderHandoff).toBe(false)
    session.finishTurn(token)
    let finish!: () => void
    session.transport = { async sendMessages() { return new ReadableStream<UIMessageChunk>({ start(controller) {
      controller.enqueue({ type: "start", messageId: "running" })
      finish = () => { controller.enqueue({ type: "finish" }); controller.close() }
    } }) }, async reconnectToStream() { return null } }
    const pending = session.chat.sendMessage({ text: "Запрос" })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(session.selectProvider("kimi")).toBe(false)
    finish(); await pending
    expect(session.selectProvider("kimi")).toBe(true)
  })

  it("retains a stopped provider handoff when the same chat is remounted", async () => {
    const sessions = new DocumentChatSessions()
    const session = sessions.get("profile:stopped", "stopped", structuredClone(history))
    session.selectProvider("kimi", "codex")
    session.prepareProviderTurn(context, () => {})
    session.transport = { async sendMessages(options) {
      return new ReadableStream<UIMessageChunk>({ start(controller) {
        controller.enqueue({ type: "start", messageId: "stopped-answer" })
        options.abortSignal?.addEventListener("abort", () => controller.close())
      } })
    }, async reconnectToStream() { return null } }
    const pending = session.chat.sendMessage({ text: "Продолжай" })
    await new Promise(resolve => setTimeout(resolve, 0))
    await session.cancel()
    await pending
    const remounted = sessions.get("profile:stopped", "stopped", structuredClone(history))
    expect(remounted).toBe(session)
    expect(remounted.needsProviderHandoff).toBe(true)
    expect(remounted.chat.messages.slice(0, 2)).toEqual(history)
  })

  it("uses the selected provider after async availability changes without replacing chat history", async () => {
    const sessions = new DocumentChatSessions()
    const session = sessions.get("profile:chat", "chat", [])
    session.transport = reply("wrong initial provider")
    session.transport = reply("selected Codex provider")
    await session.chat.sendMessage({ text: "Создай страницу" })
    expect(session.chat.messages.at(-1)?.parts).toContainEqual(expect.objectContaining({ type: "text", text: "selected Codex provider" }))
    session.transport = reply("selected second provider")
    await session.chat.sendMessage({ text: "Продолжи" })
    expect(session.chat.messages.filter(message => message.role === "user")).toHaveLength(2)
    expect(session.chat.messages.at(-1)?.parts).toContainEqual(expect.objectContaining({ type: "text", text: "selected second provider" }))
  })

  it("retains a running conversation while another space is mounted", async () => {
    const sessions = new DocumentChatSessions()
    const session = sessions.get("profile:a", "a", [])
    let finish!: () => void
    session.transport = { async sendMessages() {
      return new ReadableStream<UIMessageChunk>({ start(controller) {
        controller.enqueue({ type: "start", messageId: "answer" })
        controller.enqueue({ type: "text-start", id: "text" })
        controller.enqueue({ type: "text-delta", id: "text", delta: "Работаю" })
        finish = () => { controller.enqueue({ type: "text-end", id: "text" }); controller.enqueue({ type: "finish" }); controller.close() }
      } })
    }, async reconnectToStream() { return null } }
    const pending = session.chat.sendMessage({ text: "Организуй записи" })
    await new Promise(resolve => setTimeout(resolve, 0))
    sessions.get("profile:b", "b", [])
    const remounted = sessions.get("profile:a", "a", [])
    expect(remounted.chat.status).toBe("streaming")
    expect(remounted.chat.messages.at(-1)?.parts).toContainEqual(expect.objectContaining({ text: "Работаю" }))
    finish(); await pending
    expect(remounted.chat.status).toBe("ready")
    expect(sessions.get("other-profile:a", "a", []).chat.messages).toEqual([])
  })

  it("retains preparation across remounts and imports newer stored history only while idle", () => {
    const sessions = new DocumentChatSessions()
    const session = sessions.get("profile:a", "a", [])
    session.setPreparing(true)
    const newer: UIMessage[] = [{ id: "remote-message", role: "user", parts: [{ type: "text", text: "Запрос с другого устройства" }] }]
    const remounted = sessions.get("profile:a", "a", newer)
    expect(remounted.getPreparing()).toBe(true)
    expect(remounted.chat.messages).toEqual([])
    session.setPreparing(false)
    session.receive(newer)
    expect(remounted.chat.messages).toEqual(newer)
  })

  it("receives SDK errors even when sendMessage resolves, and can retry the same user turn", async () => {
    const session = new DocumentChatSessions().get("profile:chat", "chat", [])
    let failure = ""
    session.onError = error => { failure = error.message }
    session.transport = { async sendMessages() { throw new Error("connection lost") }, async reconnectToStream() { return null } }
    await session.chat.sendMessage({ text: "Не потерять запрос" })
    expect(failure).toBe("connection lost")
    expect(session.chat.status).toBe("error")
    session.transport = reply("Готово")
    await session.chat.regenerate()
    expect(session.chat.messages.filter(message => message.role === "user")).toHaveLength(1)
    expect(session.chat.messages.at(-1)?.parts).toContainEqual(expect.objectContaining({ text: "Готово" }))
  })

  it("recovers composer text and mentions per profile without leaking to another chat", () => {
    const values = new Map<string, string>()
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) }, removeItem: (key: string) => { values.delete(key) } }
    writeComposerDraft(storage, "profile:a", { text: "Продолжить позже", mentions: [{ id: "note", title: "Запись" }] })
    expect(readComposerDraft(storage, "profile:a")).toEqual({ text: "Продолжить позже", mentions: [{ id: "note", title: "Запись" }] })
    expect(readComposerDraft(storage, "other-profile:a")).toEqual({ text: "", mentions: [] })
    writeComposerDraft(storage, "profile:a", { text: "", mentions: [] })
    expect(readComposerDraft(storage, "profile:a").text).toBe("")
  })
  it("cancels preparation and ignores an old turn's completion", async () => {
    const session = new DocumentChatSessions().get("profile:a", "a", [])
    const first = session.beginTurn()
    expect(session.getPreparing()).toBe(true)
    await session.cancel()
    expect(session.isCurrentTurn(first)).toBe(false)
    const second = session.beginTurn()
    session.finishTurn(first)
    expect(session.getPreparing()).toBe(true)
    session.finishTurn(second)
    expect(session.getPreparing()).toBe(false)
  })

  it("accepts same-count persisted corrections while idle without replaying older snapshots", () => {
    const original: UIMessage[] = [{ id: "a", role: "assistant", parts: [{ type: "text", text: "Partial" }] }]
    const corrected: UIMessage[] = [{ id: "a", role: "assistant", parts: [{ type: "text", text: "Final" }] }]
    const session = new DocumentChatSessions().get("profile:a", "a", original)
    const token = session.beginTurn()
    session.receive(corrected)
    expect(session.chat.messages).toEqual(original)
    session.finishTurn(token)
    session.receive(corrected)
    expect(session.chat.messages).toEqual(corrected)
    session.receive(original)
    session.receive([])
    expect(session.chat.messages).toEqual(corrected)
  })

  it("publishes scoped background activity for preparation and streams", async () => {
    const sessions = new DocumentChatSessions()
    let changes = 0
    const unsubscribe = sessions.subscribe(() => { changes++ })
    const session = sessions.get("profile:a", "a", [])
    session.configure({ scope: "profile", spaceId: "space", spaceName: "Space", chatId: "chat", title: "Title" })
    const before = sessions.getSnapshot()
    const token = session.beginTurn()
    expect(sessions.getSnapshot()).toBeGreaterThan(before)
    expect(sessions.getActive("profile")[0].metadata?.chatId).toBe("chat")
    expect(sessions.getActive("other")).toEqual([])
    session.finishTurn(token)
    expect(sessions.getActive("profile")).toEqual([])
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    session.transport = { ...reply("Done"), async sendMessages(options) { await gate; return reply("Done").sendMessages(options) } }
    const pending = session.chat.sendMessage({ text: "Work" })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(sessions.getActive("profile")).toHaveLength(1)
    release()
    await pending
    expect(sessions.getActive("profile")).toEqual([])
    expect(changes).toBeGreaterThan(3)
    unsubscribe()
  })

  it("stops a background stream through the session", async () => {
    const session = new DocumentChatSessions().get("profile:a", "a", [])
    let aborted = false
    session.transport = { async sendMessages(options) {
      return new ReadableStream<UIMessageChunk>({ start(controller) {
        controller.enqueue({ type: "start", messageId: "answer" })
        options.abortSignal?.addEventListener("abort", () => { aborted = true; controller.close() })
      } })
    }, async reconnectToStream() { return null } }
    const pending = session.chat.sendMessage({ text: "Work" })
    await new Promise(resolve => setTimeout(resolve, 0))
    await session.cancel()
    await pending
    expect(aborted).toBe(true)
    expect(session.chat.status).toBe("ready")
  })

  it("cancels a named conversation only inside its profile", async () => {
    const sessions = new DocumentChatSessions()
    const a = sessions.get("a:chat", "chat", [])
    const b = sessions.get("b:chat", "chat", [])
    a.configure({ scope: "a", spaceId: "space", spaceName: "Space", chatId: "chat", title: "A" })
    b.configure({ scope: "b", spaceId: "space", spaceName: "Space", chatId: "chat", title: "B" })
    const tokenA = a.beginTurn(), tokenB = b.beginTurn()
    await sessions.cancelChat("a", "chat")
    expect(a.isCurrentTurn(tokenA)).toBe(false)
    expect(b.isCurrentTurn(tokenB)).toBe(true)
    expect(b.getPreparing()).toBe(true)
  })

})

describe("transcript snapshots", () => {
  const message = (id: string, text: string): UIMessage => ({ id, role: "user", parts: [{ type: "text", text }] })
  it("tell a replayed transcript from a changed one without serialising all of it", () => {
    const a = [message("1", "one"), message("2", "two")]
    expect(snapshotKey(a)).toBe(snapshotKey([message("1", "one"), message("2", "two")]))
    expect(snapshotKey(a)).not.toBe(snapshotKey([message("1", "one"), message("2", "two!")]))
    expect(snapshotKey(a)).not.toBe(snapshotKey([...a, message("3", "three")]))
    expect(snapshotKey([])).toBe("0||")
  })
})
