import { describe, expect, it, vi } from "vitest"
vi.mock("../../trpc", () => ({ createHeadlessContext: () => ({}) }))
import { createDocumentGoraToolHandler, DOCUMENT_GORA_OPERATIONS } from "../hub-gora-tool"

describe("the gora tool of a space chat", () => {
  const run = createDocumentGoraToolHandler("chat", { loadSection: async () => { throw new Error("must not load") } })
  const text = (result: Awaited<ReturnType<typeof run>>) => result.content[0].text

  it("lists only the sections a space chat may use", async () => {
    const result = await run({ action: "catalog" })
    expect(Object.keys(JSON.parse(text(result)).sections)).toEqual(Object.keys(DOCUMENT_GORA_OPERATIONS))
    expect(text(result)).not.toContain("finance")
  })

  it("refuses money, boards and unlisted operations before any section loads", async () => {
    for (const input of [
      { action: "call", section: "finance", operation: "transactionsCreate" },
      { action: "call", section: "boards", operation: "tasksDelete" },
      { action: "call", section: "calendar", operation: "eventsDelete" },
      { action: "call", section: "systemAgents", operation: "archive" },
      { action: "catalog", section: "finance" },
    ]) {
      const result = await run(input)
      expect(result.isError, JSON.stringify(input)).toBe(true)
    }
  })
})
