import { describe, expect, it } from "vitest"
import { plainMentionText } from "./mention-title"

describe("plainMentionText", () => {
  it("turns the agent token at the start into its name and a colon", () => {
    expect(plainMentionText("@[sysagent:qa-helper] ответь одним словом: привет", () => "QA Помощник")).toBe("QA Помощник: ответь одним словом: привет")
  })
  it("falls back to the handle in words, and names a later agent without a colon", () => {
    expect(plainMentionText("@[sysagent:qa-helper] сделай @[sysagent:architect] план")).toBe("Qa helper: сделай Architect план")
  })
  it("keeps the file name, drops quotes and secrets", () => {
    expect(plainMentionText("посмотри @[file:local:src/a/b.ts] {{secret:API_KEY}} @[quote:x:y]")).toBe("посмотри b.ts")
  })
})
