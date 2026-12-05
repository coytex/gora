import { describe, expect, it } from "vitest"
import { forgetHubOpenMemory, readHubOpenMemory, rememberHubOpenMemory } from "../hub-open-memory"

const fake = () => {
  const data = new Map<string, string>()
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) }
}

describe("the Hub chat remembered from the last run", () => {
  it("round-trips scope and chat id, and forgets", () => {
    const storage = fake()
    expect(readHubOpenMemory(storage)).toBeNull()
    rememberHubOpenMemory(storage, { scope: "scope-1", chatId: "hub-1" })
    expect(readHubOpenMemory(storage)).toEqual({ scope: "scope-1", chatId: "hub-1" })
    forgetHubOpenMemory(storage)
    expect(readHubOpenMemory(storage)).toBeNull()
  })

  it("ignores garbage and storage that throws", () => {
    const storage = fake()
    storage.setItem("gora:hub-open", "{broken")
    expect(readHubOpenMemory(storage)).toBeNull()
    storage.setItem("gora:hub-open", JSON.stringify({ scope: "", chatId: "x" }))
    expect(readHubOpenMemory(storage)).toBeNull()
    const full = { getItem: () => null, setItem: () => { throw new Error("quota") }, removeItem: () => { throw new Error("blocked") } }
    expect(() => rememberHubOpenMemory(full, { scope: "s", chatId: "c" })).not.toThrow()
    expect(() => forgetHubOpenMemory(full)).not.toThrow()
  })
})
