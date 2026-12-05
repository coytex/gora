import { describe, expect, it } from "vitest"
import { openBoardCard } from "../open-card"

describe("a click on a board card", () => {
  const calls: string[] = []
  const deps = { openChat: (id: string) => void calls.push(`chat:${id}`), openDraft: (id: string) => void calls.push(`draft:${id}`) }

  it("opens that card's chat, whichever column it is in", () => {
    for (const status of ["working", "needs-input", "done", "review"]) {
      calls.length = 0
      openBoardCard({ id: `${status}-card`, chatId: `chat-${status}`, isDraft: false }, deps)
      expect(calls).toEqual([`chat:chat-${status}`])
    }
  })

  it("opens a draft in the new-chat form instead", () => {
    calls.length = 0
    openBoardCard({ id: "d1", chatId: "", isDraft: true }, deps)
    expect(calls).toEqual(["draft:d1"])
  })
})
