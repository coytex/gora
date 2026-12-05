import { describe, expect, it } from "vitest"
import { attachmentSummary, attachmentSummaryParts } from "../attachment-summary"
import { countRu, pluralRu } from "../pluralize"
import { subChatDisplayName } from "../sub-chat-name"

describe("pluralRu", () => {
  it("picks the Russian form by the last digits", () => {
    const forms: [string, string, string] = ["файл", "файла", "файлов"]
    expect(pluralRu(1, forms)).toBe("файл")
    expect(pluralRu(3, forms)).toBe("файла")
    expect(pluralRu(5, forms)).toBe("файлов")
    expect(pluralRu(11, forms)).toBe("файлов")
    expect(pluralRu(21, forms)).toBe("файл")
    expect(countRu(22, forms)).toBe("22 файла")
  })
})

describe("attachmentSummary", () => {
  it("names one item without a count and several with one", () => {
    expect(attachmentSummaryParts({ images: 2, quotes: 1 })).toEqual(["2 изображения", "выделенный текст"])
    expect(attachmentSummary({ images: 1 })).toBe("Изображение")
    expect(attachmentSummary({ code: 5 })).toBe("5 фрагментов кода")
    expect(attachmentSummary({})).toBe("")
  })
})

describe("subChatDisplayName", () => {
  it("shows the stored default and empty names in Russian", () => {
    expect(subChatDisplayName("New Chat")).toBe("Новый чат")
    expect(subChatDisplayName("")).toBe("Новый чат")
    expect(subChatDisplayName(null)).toBe("Новый чат")
    expect(subChatDisplayName("План переезда")).toBe("План переезда")
  })
})
