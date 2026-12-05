import { describe, expect, it } from "vitest"
import { engineLabel, runModelLabel } from "../engine-label"

describe("engine label of a subagent", () => {
  it("provider alone when the model is unknown, never an empty separator", () => {
    expect(engineLabel({ provider: "kimi" })).toBe("Kimi")
    expect(engineLabel({ provider: "kimi", model: null })).toBe("Kimi")
    expect(engineLabel({ provider: "codex", model: "  " })).toBe("Codex")
    expect(engineLabel({ provider: "kimi" })).not.toMatch(/undefined|null|·/)
  })

  it("provider and model, the provider left out when the model name says it", () => {
    expect(engineLabel({ provider: "codex", model: "gpt-6-luna" })).toBe("Codex · GPT-6 Luna")
    expect(engineLabel({ provider: "claude-code", model: "opus" })).toBe("Claude Opus")
    expect(engineLabel({ provider: "kimi", model: "kimi-k2" })).toBe("Kimi K2")
  })

  it("an API agent: the connection id is the provider", () => {
    expect(engineLabel({ provider: "openai:deepseek", model: "deepseek-v4-pro" })).toBe("DeepSeek V4 Pro")
    expect(engineLabel({ provider: "openai:local-qwen38", model: "qwen3-27b" })).toBe("local-qwen38 · Qwen 3 27b")
  })

  it("the level is appended the way the model picker labels it, once", () => {
    expect(runModelLabel("opus", "high")).toBe("Claude Opus · Глубоко")
    expect(runModelLabel("gpt-6-luna[high]", "high")).toBe("GPT-6 Luna · Глубоко")
    expect(runModelLabel("opus", "ultra:high")).toBe("Claude Opus")
    expect(runModelLabel("opus", null)).toBe("Claude Opus")
    expect(runModelLabel(null, "high")).toBeNull()
  })
  it("leaves out a connection id nobody reads when the model is known", () => {
    expect(engineLabel({ provider: "acp:local-dcbad59c-6584-49e4-95cf-808ab02d1d62", model: "lfm2.5-24b-a2b" })).not.toContain("dcbad59c")
    expect(engineLabel({ provider: "openai:b03a7e2e-48bc-4222-a551-bcdd00a82c4a", model: "deepseek-v4.1-flash" })).not.toContain("b03a7e2e")
  })
})
