import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

// The «Шаги 3/7 · текущий шаг» line sits above the composer, inside the reading column.
// Source-level guard: the composer itself needs half the app to render.
const source = readFileSync(resolve(__dirname, "chat-input-area.tsx"), "utf8")

describe("chat-input-area", () => {
  it("renders the steps line for the sub-chat, above the prompt input", () => {
    const line = source.indexOf("<StepsLine subChatId={subChatId} />")
    const prompt = source.indexOf("<PromptInput")
    expect(line).toBeGreaterThan(-1)
    expect(prompt).toBeGreaterThan(line)
  })

  it("takes the line from the dock tabs, not from the old details widget", () => {
    expect(source).toContain('from "../../dock/tabs/steps-line"')
    expect(source).not.toContain("todo-widget")
  })
})
