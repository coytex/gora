import { describe, expect, it } from "vitest"
import {
  getStoredMessageCount,
  hasStoredTranscriptData,
  orderHubSubChats,
  selectCanonicalHubChat,
  selectCanonicalHubSubChat,
} from "../hub-chat-selection"

describe("Hub chat selection", () => {
  it("opens existing history instead of a newer empty Hub tab", () => {
    const history = {
      id: "history",
      messages: JSON.stringify([
        { id: "user-1", role: "user" },
        { id: "assistant-1", role: "assistant" },
      ]),
      createdAt: new Date(1_000),
      updatedAt: new Date(2_000),
    }
    const empty = {
      id: "empty",
      messages: "[]",
      createdAt: new Date(3_000),
      updatedAt: new Date(4_000),
    }

    expect(selectCanonicalHubSubChat([empty, history])?.id).toBe("history")
    expect(orderHubSubChats([empty, history]).map((row) => row.id)).toEqual([
      "history",
      "empty",
    ])
  })

  it("selects the history-bearing Hub chat over a newer empty duplicate", () => {
    const selected = selectCanonicalHubChat([
      {
        id: "new-empty-hub",
        updatedAt: new Date(5_000),
        subChats: [{ id: "new-empty-thread", messages: "[]" }],
      },
      {
        id: "existing-hub",
        updatedAt: new Date(1_000),
        subChats: [
          {
            id: "existing-thread",
            messages: JSON.stringify([{ id: "saved", role: "assistant" }]),
            updatedAt: new Date(2_000),
          },
        ],
      },
    ])

    expect(selected?.id).toBe("existing-hub")
  })

  it("hydrates engine-reloaded serialized messages without reading content", () => {
    const serialized = JSON.stringify([
      { id: "user", role: "user", metadata: { provider: "codex" } },
      { id: "assistant", role: "assistant", metadata: { provider: "codex" } },
    ])

    expect(getStoredMessageCount(serialized)).toBe(2)
    expect(
      selectCanonicalHubSubChat([
        { id: "empty", messages: "[]", updated_at: "2026-08-31T01:00:00Z" },
        {
          id: "reloaded",
          messages: serialized,
          updated_at: "2026-08-30T01:00:00Z",
        },
      ])?.id,
    ).toBe("reloaded")
  })

  it("uses the most recently updated history row with deterministic ties", () => {
    const rows = [
      { id: "b", messages: [{ id: "b" }], updatedAt: 2_000 },
      { id: "a", messages: [{ id: "a" }], updatedAt: 2_000 },
      { id: "older", messages: [{ id: "old" }], updatedAt: 1_000 },
    ]

    expect(selectCanonicalHubSubChat(rows)?.id).toBe("a")
  })

  it("never classifies malformed legacy transcript data as empty", () => {
    expect(hasStoredTranscriptData("[]")).toBe(false)
    expect(hasStoredTranscriptData("")).toBe(false)
    expect(hasStoredTranscriptData('[{"id":"recoverable"}')).toBe(true)
    expect(hasStoredTranscriptData('{"legacy":true}')).toBe(true)
    expect(
      selectCanonicalHubSubChat([
        { id: "new-empty", messages: "[]", updatedAt: 2_000 },
        {
          id: "recoverable-legacy",
          messages: '[{"id":"recoverable"}',
          updatedAt: 1_000,
        },
      ])?.id,
    ).toBe("recoverable-legacy")
  })

  it("prefers renderable history over a newer malformed payload", () => {
    const renderable = {
      id: "renderable",
      messages: JSON.stringify(
        Array.from({ length: 84 }, (_, index) => ({ id: `saved-${index}` })),
      ),
      updatedAt: 1_000,
    }
    const malformed = {
      id: "malformed",
      messages: '[{"id":"recoverable"}',
      updatedAt: 2_000,
    }

    expect(selectCanonicalHubSubChat([malformed, renderable])?.id).toBe(
      "renderable",
    )
    expect(
      selectCanonicalHubChat([
        { id: "malformed-hub", subChats: [malformed] },
        { id: "history-hub", subChats: [renderable] },
      ])?.id,
    ).toBe("history-hub")
  })
})
