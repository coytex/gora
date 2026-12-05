import { describe, expect, it } from "vitest"


describe("the engine of a typed line in a plain chat", () => {
  it("keeps the sub-chat's own provider and model", async () => {
    const { engineForPlainChatTurn } = await import("./chat-engine")
    expect(engineForPlainChatTurn({ provider: "codex", model: "gpt-6[high]" }, { provider: "kimi", modelId: "k3" })).toEqual({ provider: "codex", model: "gpt-6[high]" })
  })

  it("a replacement provider brings its own model, never the old provider's id", async () => {
    const { engineForPlainChatTurn } = await import("./chat-engine")
    expect(engineForPlainChatTurn({ provider: "openai:abc", model: "qwen-72b" }, { provider: "claude-code", modelId: null })).toEqual({ provider: "claude-code", model: null })
    expect(engineForPlainChatTurn({ provider: null, model: "stale-model" }, { provider: "kimi", modelId: "k3" })).toEqual({ provider: "kimi", model: "k3" })
  })

  it("no usable engine at all is none", async () => {
    const { engineForPlainChatTurn } = await import("./chat-engine")
    expect(engineForPlainChatTurn({ provider: "openai:abc", model: "m" }, null)).toBeNull()
    expect(engineForPlainChatTurn({ provider: "openai:abc", model: "m" }, { provider: "openai:xyz", modelId: "m" })).toBeNull()
  })
})
