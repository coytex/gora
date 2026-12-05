import { describe, expect, it } from "vitest"
import { resolveHubHydrationSubChatId, resolveHubOpenSubChatId } from "../hub-chat-selection"

describe("Hub renderer hydration selection", () => {
  it("replaces a persisted empty selection with the history-bearing thread", () => {
    expect(
      resolveHubHydrationSubChatId({
        canonicalSubChatId: "history",
        persistedActiveSubChatId: "empty",
        subChats: [
          {
            id: "empty",
            messages: "[]",
            updatedAt: new Date(4_000),
          },
          {
            id: "history",
            messages: '[{"id":"saved"}]',
            updatedAt: new Date(2_000),
          },
        ],
      }),
    ).toBe("history")
  })

  it("does not select a sub-chat from another workspace", () => {
    expect(
      resolveHubHydrationSubChatId({
        canonicalSubChatId: null,
        persistedActiveSubChatId: "other-workspace-thread",
        subChats: [],
      }),
    ).toBeNull()
  })

  it("keeps the persisted active conversation when it has history", () => {
    expect(
      resolveHubHydrationSubChatId({
        canonicalSubChatId: "newer-history",
        persistedActiveSubChatId: "active-history",
        subChats: [
          {
            id: "newer-history",
            messages: '[{"id":"newer"}]',
            updatedAt: new Date(4_000),
          },
          {
            id: "active-history",
            messages: '[{"id":"active"}]',
            updatedAt: new Date(2_000),
          },
        ],
      }),
    ).toBe("active-history")
  })
})

describe("Hub open selection (remembered tab)", () => {
  const subChats = [
    { id: "history", messages: '[{"id":"a"},{"id":"b"}]', createdAt: new Date(1_000), updatedAt: new Date(5_000) },
    { id: "empty-new", messages: "[]", createdAt: new Date(9_000), updatedAt: new Date(9_000) },
  ]
  it("an empty remembered tab never hides the conversation with history", () => {
    expect(resolveHubOpenSubChatId({ pinnedSubChatId: "empty-new", canonicalSubChatId: "history", persistedActiveSubChatId: "empty-new", subChats })).toBe("history")
  })
  it("a remembered tab with history stays", () => {
    const two = [...subChats, { id: "other-history", messages: '[{"id":"c"}]', createdAt: new Date(2_000), updatedAt: new Date(3_000) }]
    expect(resolveHubOpenSubChatId({ pinnedSubChatId: "other-history", canonicalSubChatId: "history", persistedActiveSubChatId: null, subChats: two })).toBe("other-history")
  })
  it("a remembered tab that no longer exists falls back to the history", () => {
    expect(resolveHubOpenSubChatId({ pinnedSubChatId: "gone", canonicalSubChatId: "history", persistedActiveSubChatId: "gone", subChats })).toBe("history")
  })
  it("when no tab has history the remembered one is kept", () => {
    const empty = [{ id: "a", messages: "[]" }, { id: "b", messages: "[]" }]
    expect(resolveHubOpenSubChatId({ pinnedSubChatId: "b", canonicalSubChatId: "a", persistedActiveSubChatId: "b", subChats: empty })).toBe("b")
  })
})
