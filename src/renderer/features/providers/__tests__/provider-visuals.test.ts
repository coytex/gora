import { describe, expect, it } from "vitest"
import { providerBrand } from "../provider-visuals"

describe("providerBrand", () => {
  it("built-in rows use their own marks", () => {
    expect(providerBrand({ kind: "claude" })).toBe("anthropic")
    expect(providerBrand({ kind: "codex" })).toBe("openai")
    expect(providerBrand({ kind: "kimi" })).toBe("kimi")
    expect(providerBrand({ kind: "cursor" })).toBe("cursor")
  })
  it("a preset shows its mark; Outrun has none (monogram), whatever models it lists", () => {
    expect(providerBrand({ kind: "compatible", presetId: "deepseek", name: "DeepSeek", hasApiKey: true })).toBe("deepseek")
    expect(providerBrand({ kind: "compatible", presetId: "openrouter", name: "OpenRouter", hasApiKey: true })).toBe("openrouter")
    expect(providerBrand({ kind: "compatible", presetId: "outrun", name: "Outrun", hasApiKey: true, modelHint: "claude-sonnet-4-6" })).toBeNull()
  })
  it("a provider stored before presets is recognised by its base URL", () => {
    expect(providerBrand({ kind: "compatible", name: "Моя Groq", baseUrl: "https://api.groq.com/openai/v1", hasApiKey: true })).toBe("groq")
  })
  it("own servers derive the mark from the name, then the model", () => {
    expect(providerBrand({ kind: "compatible", name: "Qwen3.8 27B (сервер)", baseUrl: "http://qwen38-27b:8080/v1" })).toBe("qwen")
    expect(providerBrand({ kind: "compatible", name: "LFM2.5 24B (сервер)", baseUrl: "http://x:8080/v1" })).toBe("liquid")
    expect(providerBrand({ kind: "compatible", name: "Сервер дома", baseUrl: "http://10.0.0.5:8080/v1", modelHint: "deepseek-r1" })).toBe("deepseek")
    expect(providerBrand({ kind: "compatible", name: "Ornith 1.5 35B (сервер)", baseUrl: "http://ornith-35b:8080/v1", modelHint: "model" })).toBeNull()
  })
  it("a keyed custom endpoint is not named after the models it resells", () => {
    expect(providerBrand({ kind: "compatible", name: "Мой прокси", baseUrl: "https://proxy.example/v1", hasApiKey: true, modelHint: "claude-opus-4-5" })).toBeNull()
  })
  it("ACP agents: monogram unless the name or command is a brand", () => {
    expect(providerBrand({ kind: "acp", name: "LFM2.5 8B · Qwen Code", detail: "qwen" })).toBe("qwen")
    expect(providerBrand({ kind: "acp", name: "My agent", detail: "my-agent --acp" })).toBeNull()
  })
})
