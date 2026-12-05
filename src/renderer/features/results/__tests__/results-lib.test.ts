import { describe, expect, it } from "vitest"
import type { ResultCardView } from "../../../../shared/preview-results"
import { applyErrorLine, cardStateKey, isOpenCard, isOpenResult, openCount, orderCards } from "../results-lib"

const card = (id: string, state: ResultCardView["state"], createdAt: number) => ({ id, state, createdAt }) as ResultCardView

describe("results lib", () => {
  it("lists newest first", () => {
    expect(orderCards([card("a", "accepted", 1), card("b", "waiting", 3), card("c", "rejected", 2)]).map((c) => c.id)).toEqual(["b", "c", "a"])
  })
  it("counts the cards that wait", () => {
    expect(openCount([card("a", "accepted", 1), card("b", "waiting", 3), card("c", "rework", 2), card("d", "working", 4)])).toBe(2)
    expect(isOpenResult("working")).toBe(false)
  })
})

describe("card status and apply errors", () => {
  it("reads «В сайте» for an added card and «Отменено» after the undo", () => {
    expect(cardStateKey({ state: "accepted", applied: { at: 1, auto: true } })).toBe("chat.preview.results.stateApplied")
    expect(cardStateKey({ state: "rejected", undoneAt: 5 })).toBe("chat.preview.results.stateUndone")
    expect(cardStateKey({ state: "rejected" })).toBe("chat.preview.results.stateRejected")
    expect(isOpenCard({ state: "waiting", applied: { at: 1, auto: false } })).toBe(false)
    expect(isOpenCard({ state: "waiting" })).toBe(true)
  })
  it("words each apply error", () => {
    expect(applyErrorLine({ code: "conflict", conflicts: ["a.css", "b.html"], agentAsked: true })).toEqual({ key: "chat.preview.results.applyConflict", params: { files: "a.css, b.html" }, agentAsked: true })
    expect(applyErrorLine({ code: "conflict", conflicts: [], agentAsked: false }).key).toBe("chat.preview.results.applyConflictNoFiles")
    expect(applyErrorLine({ code: "main-dirty", conflicts: [], agentAsked: false }).key).toBe("chat.preview.results.applyMainDirty")
    expect(applyErrorLine({ code: "failed", conflicts: [], message: "диск полон", agentAsked: false }).params).toEqual({ message: "диск полон" })
  })
})
