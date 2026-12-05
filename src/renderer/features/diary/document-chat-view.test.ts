import { describe, expect, it } from "vitest"
import { documentChatContextTitle, isTranscriptAtEnd } from "./document-chat-view"

describe("document chat view context", () => {
  it("keeps the running request bound to its original record while tabs change", () => {
    const context = { entryId: "original-entry", title: "Исходная запись" }
    expect(documentChatContextTitle("Другая запись", true, context)).toBe("Исходная запись")
    expect(documentChatContextTitle("Другая запись", false, context)).toBe("Другая запись")
  })

  it("does not substitute an open record for a space-wide running request", () => {
    expect(documentChatContextTitle("Открытая запись", true, { entryId: null, title: "" })).toBe("Все записи пространства")
    expect(documentChatContextTitle("Открытая запись", true, null)).toBe("Готовлю контекст…")
    expect(documentChatContextTitle(undefined, false, null)).toBe("Все записи пространства")
  })
})

describe("document transcript following", () => {
  it("keeps the reader's place when they scroll back through history", () => {
    expect(isTranscriptAtEnd({ scrollHeight: 1800, clientHeight: 500, scrollTop: 400 })).toBe(false)
    expect(isTranscriptAtEnd({ scrollHeight: 2000, clientHeight: 500, scrollTop: 400 })).toBe(false)
  })

  it("resumes following at the end, including a short transcript", () => {
    expect(isTranscriptAtEnd({ scrollHeight: 1800, clientHeight: 500, scrollTop: 1299.5 })).toBe(true)
    expect(isTranscriptAtEnd({ scrollHeight: 500, clientHeight: 500, scrollTop: 0 })).toBe(true)
  })
})
