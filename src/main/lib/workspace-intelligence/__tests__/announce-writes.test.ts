import Database from "better-sqlite3"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const publish = vi.fn()
vi.mock("../../../runtime", () => ({ getRuntime: () => ({ events: { publish } }) }))

import { appendSubChatMessages, replaceSubChatMessagesCas } from "../sub-chat-messages"
import { MESSAGES_CHANGED_COALESCE_MS } from "../messages-changed"

function makeDb() {
  const db = new Database(":memory:")
  db.exec("CREATE TABLE sub_chats (id TEXT PRIMARY KEY, chat_id TEXT, messages TEXT, message_revision INTEGER DEFAULT 0, updated_at INTEGER, session_id TEXT, stream_id TEXT)")
  db.prepare("INSERT INTO sub_chats (id, chat_id, messages) VALUES ('s1', 'c1', '[]')").run()
  return db
}

describe("every transcript write announces itself to all clients", () => {
  beforeEach(() => { vi.useFakeTimers(); publish.mockReset() })
  afterEach(() => vi.useRealTimers())

  it("an appended message (a Telegram turn, a task note) emits chat:messages-changed with the chat id", () => {
    const db = makeDb()
    appendSubChatMessages(db as never, { subChatId: "s1", messages: [{ id: "m1", role: "user", parts: [] }], returnMessages: false })
    vi.advanceTimersByTime(MESSAGES_CHANGED_COALESCE_MS + 1)
    expect(publish).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledWith("chat:messages-changed", expect.objectContaining({ subChatId: "s1", chatId: "c1", revision: 1 }))
  })

  it("a duplicate append changes nothing and says nothing; a CAS replace announces", () => {
    const db = makeDb()
    appendSubChatMessages(db as never, { subChatId: "s1", messages: [{ id: "m1", role: "user", parts: [] }] })
    vi.advanceTimersByTime(MESSAGES_CHANGED_COALESCE_MS + 1)
    publish.mockClear()
    appendSubChatMessages(db as never, { subChatId: "s1", messages: [{ id: "m1", role: "user", parts: [] }] })
    vi.advanceTimersByTime(MESSAGES_CHANGED_COALESCE_MS + 1)
    expect(publish).not.toHaveBeenCalled()
    replaceSubChatMessagesCas(db as never, { subChatId: "s1", expectedRevision: 2, messages: [{ id: "m1", role: "user", parts: [] }, { id: "m2", role: "assistant", parts: [] }] })
    vi.advanceTimersByTime(MESSAGES_CHANGED_COALESCE_MS + 1)
    expect(publish).toHaveBeenCalledWith("chat:messages-changed", expect.objectContaining({ subChatId: "s1", revision: 3 }))
  })
})
