import { expect, it } from "vitest"
import { documentChatErrorMessage } from "./document-chat-error"

it("explains stale selection validation without exposing raw Zod JSON", () => {
  const raw = JSON.stringify([{ code: "custom", message: "Selection is outside the document snapshot", path: ["documentContext"] }])
  for (const error of [new Error(raw), new Error("Selection is outside the document snapshot")]) {
    const text = documentChatErrorMessage(error)
    expect(text).toContain("Выделение устарело")
    expect(text).toContain("Повторите запрос")
    expect(text).not.toContain("documentContext")
    expect(text).not.toContain("Selection is outside")
    expect(text).not.toContain("[")
  }
})

it("retains ordinary actionable error messages", () => {
  expect(documentChatErrorMessage(new Error("Профиль данных изменился"))).toBe("Профиль данных изменился")
})
