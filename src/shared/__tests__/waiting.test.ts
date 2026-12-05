import { describe, expect, it } from "vitest"
import { waitingFingerprint, waitingLite, type WaitingItem, type WaitingList } from "../waiting"

const result: WaitingItem = {
  kind: "result", id: "c1", projectId: "p", projectName: "Demo Project", chatId: "chat1", chatName: "Цены в рублях", summary: "Готово.",
  createdAt: 5, files: 1, added: 3, removed: 1, sizes: ["phone"], shotsAt: 9, shotsFailed: false, state: "waiting", madeUp: [], madeUpPending: 0, blocks: 2,
}
const question: WaitingItem = { kind: "question", id: "n1", projectId: "p", projectName: "Demo Project", chatId: "chat2", chatName: "Меню", what: "Какие цены в рублях?", placeholder: "[ЦЕНА]", where: "script.js", createdAt: 7, blocks: 0 }

describe("waiting", () => {
  it("a result row is named after its chat, a question row after the question", () => {
    expect(waitingLite(result)).toMatchObject({ kind: "result", id: "c1", title: "Цены в рублях", blocks: 2 })
    expect(waitingLite(question)).toMatchObject({ kind: "question", id: "n1", title: "Какие цены в рублях?", summary: "" })
  })

  it("the fingerprint changes when what the owner sees changes, not otherwise", () => {
    const list: WaitingList = { items: [result, question], blocked: 2 }
    expect(waitingFingerprint(list)).toBe(waitingFingerprint({ items: [{ ...result }, { ...question }], blocked: 2 }))
    expect(waitingFingerprint(list)).not.toBe(waitingFingerprint({ items: [{ ...result, madeUpPending: 1 }, question], blocked: 2 }))
    expect(waitingFingerprint(list)).not.toBe(waitingFingerprint({ items: [question], blocked: 0 }))
  })

})
