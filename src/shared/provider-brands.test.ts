import { describe, expect, it } from "vitest"
import { LOCAL_PROVIDER_GLYPH_IDS, PROVIDER_BRAND_IDS, brandFromText, monogramOf, studioProviderBrand } from "./provider-brands"
import { STUDIO_PROVIDERS } from "./studio"
import { PROVIDER_PRESETS } from "./provider-presets"

describe("brandFromText", () => {
  it.each([
    ["Qwen3.8 27B (сервер)", "qwen"], ["LFM2.5 8B Hermes", "liquid"], ["Liquid AI", "liquid"], ["deepseek-v3.2", "deepseek"],
    ["mixtral-8x7b", "mistral"], ["gemma-3-27b", "gemma"], ["gemini-3-pro", "gemini"], ["llama-3.3-70b", "meta"],
    ["glm-4.6", "zhipu"], ["MiniMax-M2", "minimax"], ["kimi-k2", "kimi"], ["grok-4", "xai"], ["gpt-5.1", "openai"],
    ["claude-sonnet-4-6", "anthropic"], ["ollama", "ollama"], ["LM Studio", "lmstudio"], ["vllm", "vllm"],
  ])("%s -> %s", (text, brand) => expect(brandFromText(text)).toBe(brand))
  it("treats llama.cpp as a runtime, not Meta", () => {
    expect(brandFromText("llama.cpp / vLLM")).toBe("vllm")
    expect(brandFromText("llama.cpp server")).toBeNull()
    expect(brandFromText("llamacpp")).toBeNull()
  })
  it("returns null for unknown or empty text", () => {
    expect(brandFromText("Outrun")).toBeNull()
    expect(brandFromText("Ornith 1.5 35B (сервер)")).toBeNull()
    expect(brandFromText(null, undefined, "")).toBeNull()
  })
  it("first matching part wins when several are given", () => {
    expect(brandFromText("My server", "qwen3-coder")).toBe("qwen")
  })
})

describe("monogramOf", () => {
  it("takes the first letter or digit, upper-cased", () => {
    expect(monogramOf("outrun")).toBe("O")
    expect(monogramOf("  «Ключ»")).toBe("К")
    expect(monogramOf("3Commas")).toBe("3")
    expect(monogramOf("")).toBe("?")
    expect(monogramOf(undefined)).toBe("?")
  })
})

describe("studio providers", () => {
  it("local providers are glyphs, not brands", () => {
    for (const id of LOCAL_PROVIDER_GLYPH_IDS) {
      expect(studioProviderBrand(id)).toBeNull()
      expect(PROVIDER_BRAND_IDS as readonly string[]).not.toContain(id)
      expect(STUDIO_PROVIDERS as readonly string[]).toContain(id)
    }
  })
  it("cloud providers keep their brand", () => {
    expect(studioProviderBrand("openrouter")).toBe("openrouter")
    expect(studioProviderBrand("openai")).toBe("openai")
  })
})

describe("preset icons", () => {
  it("only name brands that exist, and Outrun has none", () => {
    for (const preset of PROVIDER_PRESETS) if (preset.icon) expect(PROVIDER_BRAND_IDS).toContain(preset.icon)
    expect(PROVIDER_PRESETS.find(p => p.id === "outrun")?.icon).toBeUndefined()
    expect(PROVIDER_PRESETS.find(p => p.id === "outrun")).toBeDefined()
  })
})
