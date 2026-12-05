import { describe, expect, it, vi } from "vitest"

vi.mock("electron", () => ({ app: { getPath: () => "/tmp", isPackaged: false }, safeStorage: {} }))

import { buildUserMessage, engineTurnInputSchema } from "../engine"

describe("agent-written turns", () => {
  const base = { subChatId: "s", chatId: "c", prompt: "[Task update] \"T\" (t1, e) is done." }

  it("the stored user message carries metadata.origin and the prompt text is untouched", () => {
    const origin = { kind: "agent" as const, from: "T", taskId: "t1", status: "done" as const }
    const message = buildUserMessage("m1", { prompt: base.prompt, origin }, { provider: "claude-code", model: "opus" })
    expect(message.parts).toEqual([{ type: "text", text: base.prompt }])
    expect(message.metadata).toEqual({ provider: "claude-code", model: "opus", origin })
  })

  it("an owner turn has no origin at all", () => {
    const message = buildUserMessage("m2", { prompt: "привет" }, { provider: "claude-code" })
    expect(message.metadata).toEqual({ provider: "claude-code" })
    expect(message.metadata).not.toHaveProperty("origin")
  })

  it("the turn input accepts a well-formed marker and rejects a foreign kind", () => {
    expect(engineTurnInputSchema.parse({ ...base, origin: { kind: "agent", status: "needs_input" } }).origin).toEqual({ kind: "agent", status: "needs_input" })
    expect(() => engineTurnInputSchema.parse({ ...base, origin: { kind: "owner" } })).toThrow()
  })
})
