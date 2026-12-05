import { describe, expect, it } from "vitest"
import type {
  AgentProviderId,
  ProviderAvailabilitySnapshot,
} from "../../../../../shared/provider-policy"
import { buildProviderSelectionState, getNewChatModel } from "../provider-selection"

function snapshot(
  availableProviderIds: AgentProviderId[],
): ProviderAvailabilitySnapshot {
  const provider = (id: AgentProviderId) => ({
    id,
    label: id,
    configured: availableProviderIds.includes(id),
    available: availableProviderIds.includes(id),
    credentialSource: availableProviderIds.includes(id)
      ? ("settings" as const)
      : null,
    reason: availableProviderIds.includes(id)
      ? null
      : ("not-configured" as const),
    detail: null,
  })
  return {
    revision: 1,
    canonicalDefault: "cursor",
    availableProviderIds,
    providers: {
      cursor: provider("cursor"),
      "claude-code": provider("claude-code"),
      codex: provider("codex"),
      opencode: provider("opencode"),
      qwen: provider("qwen"),
      kimi: provider("kimi"),
    },
    customModel: null,
  }
}

describe("renderer provider selection", () => {
  it("defaults new work to configured Cursor", () => {
    const state = buildProviderSelectionState(
      snapshot(["cursor", "claude-code"]),
      undefined,
    )
    expect(state.selectedProviderId).toBe("cursor")
    expect(state.requiresSetup).toBe(false)
  })

  it("never includes an unavailable provider in selector options", () => {
    const state = buildProviderSelectionState(
      snapshot(["codex"]),
      "claude-code",
    )
    expect(state.selectableProviderIds).toEqual(["codex"])
    expect(state.selectedProviderId).toBe("codex")
  })

  it("returns an explicit setup state when nothing is configured", () => {
    expect(buildProviderSelectionState(snapshot([]), "cursor")).toEqual({
      selectableProviderIds: [],
      selectedProviderId: null,
      requiresSetup: true,
    })
  })

  it("keeps available Kimi selected without assigning another provider's model", () => {
    const state = buildProviderSelectionState(snapshot(["cursor", "kimi"]), "kimi")
    expect(state.selectedProviderId).toBe("kimi")
    const model = getNewChatModel(state.selectedProviderId!, {
      claudeModelId: "opus", codexModelId: "gpt-6.1-sol", codexThinking: "high",
      cursorModel: "default[]", customModel: "anthropic/claude-sonnet-4.5",
    })
    expect(model).toBeUndefined()
    expect(JSON.parse(JSON.stringify({ provider: state.selectedProviderId, model }))).toEqual({ provider: "kimi" })
  })

  it("preserves model routing for providers whose model is chosen in Gora", () => {
    const models = { claudeModelId: "sonnet", codexModelId: "gpt-6.1-sol/high", codexThinking: "high", cursorModel: "default[]", customModel: "openai/gpt-5" }
    expect(getNewChatModel("claude-code", models)).toBe("sonnet")
    expect(getNewChatModel("codex", models)).toBe("gpt-6.1-sol/high")
    expect(getNewChatModel("cursor", models)).toBe("default[]")
    expect(getNewChatModel("opencode", models)).toBe("openai/gpt-5")
    expect(getNewChatModel("qwen", models)).toBe("openai/gpt-5")
  })

  it("offers a configured direct endpoint without treating it as Claude or ACP", () => {
    const available = { ...snapshot([]), openaiCompatible: [{ id: "openai:local" as const, name: "Local", baseUrl: "http://localhost:1234/v1", models: ["local-model"], defaultModel: null, enabled: true, hasApiKey: false }] }
    expect(buildProviderSelectionState(available, "openai:local").selectedProviderId).toBe("openai:local")
    const models = { codexModelId: "codex-model", codexThinking: "high", claudeModelId: "opus", openAICompatibleModel: "organization/exact-model" }
    expect(getNewChatModel("openai:local", models)).toBe("organization/exact-model")
    expect(getNewChatModel("openai:local", { ...models, openAICompatibleModel: undefined })).toBeUndefined()
  })
  it.each([
    ["future-model/high", "future-model/high"],
    ["organization/exact-model", "organization/exact-model"],
    ["future-model", "future-model"],
    ["", undefined],
  ])("passes the discovered Codex ID %s without inventing effort", (id, expected) => {
    expect(getNewChatModel("codex", { codexModelId: id, codexThinking: "high" })).toBe(expected)
  })

})
