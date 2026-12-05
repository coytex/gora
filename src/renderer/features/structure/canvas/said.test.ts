import { describe, expect, it } from "vitest"
import { sayOnce } from "./said"

describe("sayOnce", () => {
  it("says each wording once for one far card: calls, writes, writes is calls, writes", () => {
    expect([...sayOnce([["r", "вызывает"], ["r", "пишет"], ["r", "пишет"]])]).toEqual([["r", "вызывает, пишет"]])
  })
  it("keeps the order of the lines and keeps far cards apart", () => {
    expect([...sayOnce([["a", "читает"], ["b", "пишет"], ["a", "вызывает"], ["a", "читает"]])]).toEqual([["a", "читает, вызывает"], ["b", "пишет"]])
  })
  it("drops an empty wording and says nothing for a card with none", () => {
    expect([...sayOnce([["a", ""], ["b", "читает"]])]).toEqual([["a", ""], ["b", "читает"]])
  })
})
