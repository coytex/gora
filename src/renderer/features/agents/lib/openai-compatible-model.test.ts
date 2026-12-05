import { describe, expect, it } from "vitest"
import { latestOpenAICompatibleModel, openAICompatibleModelKey, resolveOpenAICompatibleModel } from "./openai-compatible-model"

const provider = { id: "openai:local" as const, name: "Local", baseUrl: "http://localhost:1234/v1", models: ["default-model"], defaultModel: null, enabled: true, hasApiKey: false }

describe("OpenAI-compatible model selection", () => {
  it("isolates exact model IDs by endpoint and conversation", () => {
    const selections = { [openAICompatibleModelKey(provider.id, "chat-a")]: "team/model:latest" }
    expect(resolveOpenAICompatibleModel(selections, provider, "chat-a")).toBe("team/model:latest")
    expect(resolveOpenAICompatibleModel(selections, provider, "chat-b")).toBe("default-model")
    expect(resolveOpenAICompatibleModel(selections, { ...provider, id: "openai:other" }, "chat-a")).toBe("default-model")
  })
  it("preserves a saved ID missing from a changed catalogue", () => {
    const selections = { [openAICompatibleModelKey(provider.id, "chat-a")]: "original" }
    expect(resolveOpenAICompatibleModel(selections, provider, "chat-a", [{ id: "new-model" }])).toBe("original")
  })
  it("restores the model of this endpoint without borrowing a foreign model", () => {
    const messages = [{ role: "assistant", metadata: { provider: provider.id, model: "saved-model" } }, { role: "assistant", metadata: { provider: "codex", model: "foreign" } }]
    expect(latestOpenAICompatibleModel(messages, provider.id)).toBe("saved-model")
    expect(latestOpenAICompatibleModel(messages, "openai:other")).toBeUndefined()
    expect(resolveOpenAICompatibleModel({}, provider, "chat-a", [], "saved-model")).toBe("saved-model")
  })
  it("restores the explicit model seeded on a newly created user turn", () => {
    expect(latestOpenAICompatibleModel([{ role: "user", metadata: { provider: provider.id, model: "chosen-before-first-send" } }], provider.id)).toBe("chosen-before-first-send")
  })
  it("uses the discovered default only when no selection or manual default exists", () => {
    expect(resolveOpenAICompatibleModel({}, { ...provider, models: [] }, "", [{ id: "discovered" }])).toBe("discovered")
    expect(resolveOpenAICompatibleModel({}, { ...provider, models: [] })).toBe("")
  })
})
