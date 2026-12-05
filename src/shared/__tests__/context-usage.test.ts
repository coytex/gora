import { describe, expect, it } from "vitest"
import { contextTokensOf, pickModelContextWindow, resolveContextUsage, resolveContextWindow } from "../context-usage"

// Real numbers from the production DB: Claude Code on Opus, last call of the turn.
const opusTurn = { inputTokens: 2, cacheReadInputTokens: 307_567, cacheCreationInputTokens: 4_555, outputTokens: 1_542, totalTokens: 1_544 }
const assistant = (metadata: Record<string, unknown>) => ({ role: "assistant", metadata, parts: [] })

describe("context tokens", () => {
  it("Anthropic: input + cache read + cache creation of the last call, no output", () => {
    expect(contextTokensOf(opusTurn, "claude-code")).toBe(312_124)
  })
  it("Codex: the last call's prompt (total minus output)", () => {
    expect(contextTokensOf({ inputTokens: 738, outputTokens: 359, totalTokens: 130_761 }, "codex")).toBe(130_402)
  })
  it("an explicit contextTokens wins (and 0 is a real reading after a compaction)", () => {
    expect(contextTokensOf({ ...opusTurn, contextTokens: 0 }, "claude-code")).toBe(0)
    expect(contextTokensOf({ contextTokens: 41_000, inputTokens: 5 }, "claude-code")).toBe(41_000)
  })
  it("a message without usage says nothing", () => {
    expect(contextTokensOf({ modelContextWindow: 200_000 }, "claude-code")).toBeUndefined()
  })
})

describe("context window", () => {
  it("312k of a 200k default is the 1M tier, not 100 %", () => {
    expect(resolveContextWindow({ contextTokens: 312_124, provider: "claude-code" })).toEqual({ tokens: 1_000_000, assumed: true })
  })
  it("the engine's report wins while the context fits it", () => {
    expect(resolveContextWindow({ reported: 258_400, contextTokens: 130_402, provider: "codex" })).toEqual({ tokens: 258_400, assumed: false })
  })
  it("[1m] in the model id means 1M", () => {
    expect(resolveContextWindow({ contextTokens: 10, provider: "claude-code", model: "opus[1m]" }).tokens).toBe(1_000_000)
  })
  it("an engine that reports no window has none: no invented percent", () => {
    expect(resolveContextWindow({ contextTokens: 90_000, provider: "kimi" }).tokens).toBeNull()
  })
  it("a context beyond 1M has no honest window", () => {
    expect(resolveContextWindow({ contextTokens: 1_200_000, provider: "claude-code" }).tokens).toBeNull()
  })
  it("picks the main model's window from the SDK's per-model usage", () => {
    const modelUsage = { "claude-opus-5-5[1m]": { contextWindow: 1_000_000 }, "claude-haiku-5": { contextWindow: 200_000 } }
    expect(pickModelContextWindow(modelUsage, "claude-opus-5-5")).toBe(1_000_000)
    expect(pickModelContextWindow(modelUsage, "claude-haiku-5")).toBe(200_000)
    expect(pickModelContextWindow(modelUsage, null)).toBe(1_000_000)
    expect(pickModelContextWindow(undefined, "x")).toBeUndefined()
  })
})

describe("resolveContextUsage over a chat", () => {
  it("a tool loop: the latest turn's reading, not a sum of turns", () => {
    const messages = [
      assistant({ contextTokens: 60_000, inputTokens: 3, cacheReadInputTokens: 59_000, cacheCreationInputTokens: 997 }),
      assistant({ contextTokens: 140_000 }),
      { role: "user", parts: [] },
    ]
    const usage = resolveContextUsage(messages, "claude-code")
    expect(usage).toMatchObject({ tokens: 140_000, window: 200_000, estimated: false })
  })
  it("drops after an auto-compaction", () => {
    const messages = [assistant({ contextTokens: 190_000 }), assistant({ contextTokens: 18_000 })]
    expect(resolveContextUsage(messages, "claude-code").tokens).toBe(18_000)
    expect(resolveContextUsage([...messages, assistant({ contextTokens: 0 })], "claude-code").tokens).toBe(0)
  })
  it("legacy messages (no contextTokens, no window) of the 312k chat read 31 %, not 100 %", () => {
    const usage = resolveContextUsage([assistant(opusTurn)], "claude-code")
    expect(usage.tokens).toBe(312_124)
    expect(usage.window).toBe(1_000_000)
  })
  it("engine without usage: an estimate and no window (Kimi)", () => {
    const usage = resolveContextUsage([{ role: "assistant", parts: [{ text: "x".repeat(400_000) }] }], "kimi")
    expect(usage).toMatchObject({ tokens: 100_000, window: null, estimated: true })
  })
  it("zeroed provider usage falls back to the estimate", () => {
    const usage = resolveContextUsage([{ role: "assistant", metadata: { inputTokens: 0, outputTokens: 0 }, parts: [{ text: "x".repeat(4_000) }] }], "claude-code")
    expect(usage).toMatchObject({ tokens: 1_000, estimated: true })
  })
})
