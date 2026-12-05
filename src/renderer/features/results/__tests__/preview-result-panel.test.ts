import { describe, expect, it, vi } from "vitest"

vi.mock("../../../lib/trpc", () => ({ trpc: {} }))
vi.mock("../use-result-actions", () => ({ useResultActions: () => ({}) }))

import { resultHasMore } from "../preview-result-panel"

const none = { summary: "", madeUp: [], overlaps: [], sizes: [] }

describe("resultHasMore", () => {
  it("is false for a card that says nothing the decision row does not", () => {
    expect(resultHasMore(none)).toBe(false)
    expect(resultHasMore({ ...none, summary: "   \n" })).toBe(false)
  })
  it("is true for the agent's words, made-up items, overlapping cards or pictures", () => {
    expect(resultHasMore({ ...none, summary: "Поменял заголовок." })).toBe(true)
    expect(resultHasMore({ ...none, madeUp: [{} as never] })).toBe(true)
    expect(resultHasMore({ ...none, overlaps: [{ cardId: "a", chatId: "b", chatName: "c" }] })).toBe(true)
    expect(resultHasMore({ ...none, sizes: ["desktop" as never] })).toBe(true)
  })
})
