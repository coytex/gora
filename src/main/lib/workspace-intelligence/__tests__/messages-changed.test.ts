import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { CHAT_MESSAGES_CHANGED_CHANNEL } from "../../../../shared/chat-events"

const publish = vi.fn()
vi.mock("../../../runtime", () => ({ getRuntime: () => ({ events: { publish } }) }))
vi.mock("../activity", () => ({
  workspaceStatement: (db: { rows: Record<string, { chat_id: string }> }) => ({ get: (id: string) => db.rows[id] ?? null }),
}))

import { announceMessagesChanged, MESSAGES_CHANGED_COALESCE_MS } from "../messages-changed"

const db = { rows: { s1: { chat_id: "c1" }, s2: { chat_id: "c2" } } } as never

describe("announceMessagesChanged", () => {
  beforeEach(() => { vi.useFakeTimers(); publish.mockReset() })
  afterEach(() => vi.useRealTimers())

  test("one event per sub-chat for a burst of writes, with the newest revision and the chat id", () => {
    announceMessagesChanged(db, "s1", 4)
    announceMessagesChanged(db, "s1", 6)
    announceMessagesChanged(db, "s2", 2)
    expect(publish).not.toHaveBeenCalled()
    vi.advanceTimersByTime(MESSAGES_CHANGED_COALESCE_MS + 1)
    expect(publish).toHaveBeenCalledTimes(2)
    expect(publish).toHaveBeenCalledWith(CHAT_MESSAGES_CHANGED_CHANNEL, expect.objectContaining({ subChatId: "s1", chatId: "c1", revision: 6 }))
    expect(publish).toHaveBeenCalledWith(CHAT_MESSAGES_CHANGED_CHANNEL, expect.objectContaining({ subChatId: "s2", chatId: "c2", revision: 2 }))
  })

  test("a later write after the event goes out announces again; an unknown sub-chat is silent", () => {
    announceMessagesChanged(db, "s1", 1)
    vi.advanceTimersByTime(MESSAGES_CHANGED_COALESCE_MS + 1)
    announceMessagesChanged(db, "s1", 2)
    announceMessagesChanged(db, "gone", 1)
    vi.advanceTimersByTime(MESSAGES_CHANGED_COALESCE_MS + 1)
    expect(publish).toHaveBeenCalledTimes(2)
  })
})
