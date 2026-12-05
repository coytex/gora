import { describe, expect, it } from "vitest"
import { isOpenRouterBaseUrl } from "../openrouter"

describe("isOpenRouterBaseUrl", () => {
  it("accepts the Anthropic-style and OpenAI-style OpenRouter URLs", () => {
    expect(isOpenRouterBaseUrl("https://openrouter.ai/api")).toBe(true)
    expect(isOpenRouterBaseUrl("https://openrouter.ai/api/v1/")).toBe(true)
    expect(isOpenRouterBaseUrl("https://api.anthropic.com")).toBe(false)
    expect(isOpenRouterBaseUrl(undefined)).toBe(false)
  })
})
