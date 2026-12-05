import { createStore } from "jotai"
import { describe, expect, it } from "vitest"
import { backgroundTasksHiddenBeforeAtomFamily } from "./atoms"

describe("backgroundTasksHiddenBeforeAtomFamily", () => {
  it("hides nothing until the owner clears finished items", () => {
    expect(createStore().get(backgroundTasksHiddenBeforeAtomFamily("chat-a"))).toBeNull()
  })

  it("is kept per chat", () => {
    const store = createStore()
    store.set(backgroundTasksHiddenBeforeAtomFamily("chat-a"), 1000)
    expect(store.get(backgroundTasksHiddenBeforeAtomFamily("chat-a"))).toBe(1000)
    expect(store.get(backgroundTasksHiddenBeforeAtomFamily("chat-b"))).toBeNull()
  })
})
