import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../../../../lib/trpc", () => ({ trpc: {}, trpcClient: {} }))

import { clearParsedTranscripts, normalizeSubChat, parsedTranscriptCount, type SubChatRow } from "../chat-detail"

const message = (n: number) => ({ id: `m${n}`, role: "assistant", parts: [{ type: "text", text: `hello ${n}` }] })
const row = (id: string, revision: number, count = 3): SubChatRow =>
  ({ id, chatId: "c", name: "n", mode: "agent", messages: JSON.stringify(Array.from({ length: count }, (_, i) => message(i))), messageRevision: revision, createdAt: new Date(0), updatedAt: new Date(0), streamId: null }) as unknown as SubChatRow

beforeEach(() => clearParsedTranscripts())

describe("shared transcript parse", () => {
  it("parses a sub-chat once however many observers select it", () => {
    const stored = row("s1", 4)
    const results = Array.from({ length: 5 }, () => normalizeSubChat(stored))
    expect(parsedTranscriptCount()).toBe(1)
    for (const result of results) expect(result.messages).toBe(results[0].messages)
    expect(results[0].messages).toHaveLength(3)
  })

  it("parses again when the revision moves or the text changes", () => {
    normalizeSubChat(row("s1", 4))
    normalizeSubChat(row("s1", 5))
    expect(parsedTranscriptCount()).toBe(2)
    normalizeSubChat(row("s1", 5, 4)) // same revision, different text
    expect(parsedTranscriptCount()).toBe(3)
  })

  it("keeps sub-chats apart and bounds what it remembers", () => {
    for (let i = 0; i < 40; i++) normalizeSubChat(row(`s${i}`, 1))
    expect(parsedTranscriptCount()).toBe(40)
    normalizeSubChat(row("s39", 1))
    expect(parsedTranscriptCount()).toBe(40)
    normalizeSubChat(row("s0", 1)) // evicted long ago
    expect(parsedTranscriptCount()).toBe(41)
  })

  it("does not cache a row without a numeric revision", () => {
    const stored = { ...row("s1", 1), messageRevision: undefined } as unknown as SubChatRow
    normalizeSubChat(stored)
    normalizeSubChat(stored)
    expect(parsedTranscriptCount()).toBe(2)
  })
})
