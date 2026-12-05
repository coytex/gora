import { describe, expect, it } from "vitest"
import { firstSentence } from "./agent-text"

describe("firstSentence", () => {
  it("is the first sentence of the purpose, never the whole text and never empty for a filled one", () => {
    expect(firstSentence("Проектирует решение: изучает код. Код не правит.")).toBe("Проектирует решение: изучает код")
    expect(firstSentence("Проверяет изменения\nВторая строка")).toBe("Проверяет изменения")
    expect(firstSentence("Одна фраза без точки")).toBe("Одна фраза без точки")
    expect(firstSentence("\n  \nВторая непустая строка. Хвост")).toBe("Вторая непустая строка")
    expect(firstSentence(null)).toBe("")
  })
})
