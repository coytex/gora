import { describe, expect, it } from "vitest"
import { acpAgentBrand } from "../../../../components/ui/provider-brand-mark"
import { BRAND_MARKS } from "../../../../components/ui/brand-icons"
import type { ProviderAvailabilitySnapshot } from "../../../../../shared/provider-policy"
import type { SubagentCatalog } from "../../../../../shared/subagent-selection"
import { openRouterRouteActive, usesOwnAcpModels } from "../acp-agent-route"
import { chatProviderStatus } from "../chat-provider"
import { ceilingLimits, engineMark, modelMark } from "../routing-marks"

const t = (key: string, params?: Record<string, string>) => `${key}${params ? JSON.stringify(params) : ""}`

describe("ACP agents in the chat engine picker", () => {
  it("answers the status of an acp:<id> chat provider from the snapshot", () => {
    const snapshot = { acpAgents: [{ id: "acp:grok", label: "Grok", state: "signed-out", available: false, detail: "Grok is not signed in." }] } as unknown as ProviderAvailabilitySnapshot
    expect(chatProviderStatus(snapshot, "acp:grok")).toEqual({ id: "acp:grok", label: "Grok", available: false, detail: "Grok is not signed in." })
    expect(chatProviderStatus(snapshot, "acp:antigravity")).toBeUndefined()
    expect(chatProviderStatus(undefined, "acp:grok")).toBeUndefined()
  })

  it("OpenCode and Qwen Code use their own models until an OpenRouter key is held; the others always do", () => {
    const withKey = { customModel: { model: "x/y", baseUrl: "https://openrouter.ai/api/v1" } }
    const otherEndpoint = { customModel: { model: "x/y", baseUrl: "https://example.test/v1" } }
    expect(openRouterRouteActive(withKey)).toBe(true)
    expect(openRouterRouteActive(otherEndpoint)).toBe(false)
    expect(usesOwnAcpModels("opencode", { customModel: null })).toBe(true)
    expect(usesOwnAcpModels("opencode", withKey)).toBe(false)
    expect(usesOwnAcpModels("qwen", otherEndpoint)).toBe(true)
    expect(usesOwnAcpModels("acp:grok", withKey)).toBe(true)
    expect(usesOwnAcpModels("acp:my-agent", null)).toBe(true)
    expect(usesOwnAcpModels("claude-code", null)).toBe(false)
    expect(usesOwnAcpModels("kimi", null)).toBe(false)
  })

  it("shows a vendored brand mark where one exists and a plain glyph otherwise; no logo is invented", () => {
    expect(acpAgentBrand({ brand: "grok", label: "Grok" })).toBe("xai")
    expect(acpAgentBrand({ brand: "qwen", label: "Qwen Code" })).toBe("qwen")
    // The spec's own brand key has no official mark here: a glyph, not a guess from the label.
    expect(acpAgentBrand({ brand: "opencode", label: "OpenCode" })).toBeNull()
    expect(acpAgentBrand({ brand: "antigravity", label: "Antigravity (Gemini)" })).toBeNull()
    // The owner's own agent has no brand key: its name may name a brand that has a mark.
    expect(acpAgentBrand({ brand: "", label: "Gemini CLI" })).toBe("gemini")
    expect(acpAgentBrand({ label: "My tool" })).toBeNull()
    expect(BRAND_MARKS.xai).toBeTypeOf("function")
  })
})

describe("routing marks for the pickers", () => {
  const catalog = {
    providers: [
      { id: "codex", label: "Codex", state: "forbidden", status: "forbidden by owner policy: Codex is on the owner's forbidden list", models: [{ id: "gpt-6", name: "GPT 6", policy: "forbidden: Codex is on the owner's forbidden list" }] },
      { id: "claude-code", label: "Claude Code", models: [
        { id: "opus", name: "Opus", policy: "forbidden: Opus is a \"top\" tier model and the owner's ceiling is \"standard\"" },
        { id: "sonnet", name: "Sonnet", policy: "allowed" },
      ] },
      { id: "kimi", label: "Kimi", state: "forbidden", status: "forbidden by owner policy: Kimi is not on the owner's allowed list", models: [] },
    ],
  } as unknown as SubagentCatalog

  it("marks a forbidden engine with the kind of rule and the reason, and leaves the usable ones alone", () => {
    expect(engineMark(catalog, "codex")).toEqual({ kind: "forbidden", reason: "Codex is on the owner's forbidden list" })
    expect(engineMark(catalog, "kimi")).toEqual({ kind: "notAllowed", reason: "Kimi is not on the owner's allowed list" })
    expect(engineMark(catalog, "claude-code")).toBeNull()
    expect(engineMark(catalog, "nowhere")).toBeNull()
    expect(engineMark(undefined, "codex")).toBeNull()
  })

  it("marks a model above the ceiling, and every model of a forbidden engine", () => {
    expect(modelMark(catalog, "claude-code", "opus")).toMatchObject({ kind: "tier" })
    expect(modelMark(catalog, "claude-code", "sonnet")).toBeNull()
    expect(modelMark(catalog, "codex", "gpt-6")).toMatchObject({ kind: "forbidden" })
    expect(modelMark(catalog, "kimi", "k3")).toMatchObject({ kind: "notAllowed" })
  })

  it("says the ceiling in words, only the parts the owner set", () => {
    expect(ceilingLimits({}, t)).toBeNull()
    expect(ceilingLimits(undefined, t)).toBeNull()
    expect(ceilingLimits({ maxTier: "standard" }, t)).toBe('chat.modelSelector.policy.ceiling{"limits":"chat.modelSelector.policy.ceilingTier{\\"tier\\":\\"standard\\"}"}')
    expect(ceilingLimits({ maxTier: "standard", maxEffort: "high" }, t)).toContain("ceilingEffort")
  })
})
