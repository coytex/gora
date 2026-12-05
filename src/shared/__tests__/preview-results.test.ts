import { describe, expect, it } from "vitest"
import { firstSentence, sharesFiles } from "../preview-results"

describe("firstSentence", () => {
  it("takes the first sentence of the first paragraph", () => {
    expect(firstSentence("Добавил секцию «Хлеб недели» между меню и часами. Проверил разметку.\n\nПодробности ниже.")).toBe("Добавил секцию «Хлеб недели» между меню и часами.")
  })
  it("drops markdown and code", () => {
    expect(firstSentence("Сделано: шапка стала `sticky`.\n\n```sh\nnpm test\n```")).toBe("Сделано: шапка стала sticky.")
  })
  it("cuts a long line", () => {
    const text = firstSentence("а".repeat(500))
    expect(text.length).toBeLessThanOrEqual(200)
    expect(text.endsWith("…")).toBe(true)
  })
  it("is empty for nothing", () => {
    expect(firstSentence("  \n ")).toBe("")
  })
})

describe("sharesFiles", () => {
  it("is true when one file is in both", () => {
    expect(sharesFiles(["a.css", "b.js"], ["c.html", "b.js"])).toBe(true)
    expect(sharesFiles(["a.css"], ["c.html"])).toBe(false)
    expect(sharesFiles([], ["c.html"])).toBe(false)
  })
})
