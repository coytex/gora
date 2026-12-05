import { describe, expect, it } from "vitest"
import { claudeResumeSessionId } from "./claude-session"

const claudeId = "01234567-89ab-cdef-0123-456789abcdef"
const foreignId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
const assistant = (metadata: Record<string, unknown>) => ({ role: "assistant", metadata })

describe("Claude resume session ownership", () => {
  it("rejects Kimi prefixes and foreign providers even when they supply valid UUIDs", () => {
    expect(claudeResumeSessionId([assistant({ provider: "kimi", sessionId: "session_kimi" })])).toBeUndefined()
    for (const provider of ["kimi", "cursor", "codex", "unknown"]) {
      expect(claudeResumeSessionId([assistant({
        provider, sessionId: foreignId, model: "claude-opus-4-6", totalCostUsd: 1, sdkMessageUuid: claudeId,
      })], foreignId, foreignId)).toBeUndefined()
    }
  })

  it("accepts explicit Claude ownership with a strict UUID", () => {
    for (const provider of ["claude-code", "claude"]) {
      expect(claudeResumeSessionId([assistant({ provider, sessionId: claudeId })])).toBe(claudeId)
    }
  })

  it("accepts legacy Claude model aliases, costs and rollback UUID evidence", () => {
    for (const model of ["claude-opus-4-6", "opus", "sonnet-4.5", "haiku-4-5", "fable-5.1", "Opus 4.6"]) {
      expect(claudeResumeSessionId([assistant({ model, sessionId: claudeId })])).toBe(claudeId)
    }
    expect(claudeResumeSessionId([assistant({ totalCostUsd: 0, sessionId: claudeId })])).toBe(claudeId)
    expect(claudeResumeSessionId([assistant({ sdkMessageUuid: foreignId, sessionId: claudeId })])).toBe(claudeId)
  })

  it("does not use generic result metadata as ownership evidence", () => {
    expect(claudeResumeSessionId([assistant({
      sessionId: claudeId, resultSubtype: "success", durationMs: 123, inputTokens: 10, outputTokens: 20,
    })], claudeId, claudeId)).toBeUndefined()
    expect(claudeResumeSessionId([assistant({ model: "opus-impostor", sessionId: claudeId })])).toBeUndefined()
  })

  it("rejects malformed session IDs even for owned Claude messages", () => {
    for (const sessionId of ["session_kimi", "1234", claudeId + "-extra", " " + claudeId, "01234567-89ab-cdef-0123-456789abcdeg", null]) {
      expect(claudeResumeSessionId([assistant({ provider: "claude-code", sessionId })], claudeId, claudeId)).toBeUndefined()
    }
  })

  it("never resumes an older Claude session after a foreign assistant", () => {
    const messages = [assistant({ provider: "claude-code", sessionId: claudeId }),
      assistant({ provider: "kimi", sessionId: "session_kimi" }), { role: "user", content: "continue" }]
    expect(claudeResumeSessionId(messages, claudeId, claudeId)).toBeUndefined()
  })

  it("ignores malicious or stale requested/stored IDs and keeps the latest owned ID", () => {
    const messages = [assistant({ provider: "claude", sessionId: claudeId })]
    expect(claudeResumeSessionId(messages, foreignId, "session_kimi")).toBe(claudeId)
    expect(claudeResumeSessionId(messages, claudeId, claudeId)).toBe(claudeId)
    expect(claudeResumeSessionId([assistant({ provider: "claude" })], claudeId, claudeId)).toBeUndefined()
  })

  it("handles empty messages and missing metadata without trusting fallback IDs", () => {
    for (const messages of [[], [{ role: "user" }], [assistant({})], [{ role: "assistant" }]]) {
      expect(claudeResumeSessionId(messages, claudeId, claudeId)).toBeUndefined()
    }
  })
})
