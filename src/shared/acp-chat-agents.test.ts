import { describe, expect, it } from "vitest"
import { acpChatAgentState, isAcpChatAgentSelectable } from "./acp-chat-agents"
import {
  getSelectableChatProviderIds,
  isChatProviderId,
  resolveChatProviderForNewWork,
  type ProviderAvailabilitySnapshot,
  type ProviderPublicStatus,
} from "./provider-policy"

const off = (id: ProviderPublicStatus["id"]): ProviderPublicStatus => ({ id, label: id, configured: false, available: false, credentialSource: null, reason: "not-configured", detail: null })
const snapshot = (acpAgents: ProviderAvailabilitySnapshot["acpAgents"]): ProviderAvailabilitySnapshot => ({
  revision: 1, canonicalDefault: "cursor", availableProviderIds: [], customModel: null, acpAgents,
  providers: { cursor: off("cursor"), "claude-code": off("claude-code"), codex: off("codex"), opencode: off("opencode"), qwen: off("qwen"), kimi: off("kimi") },
})

describe("ACP agents as chat engines", () => {
  it("reads a state from install and sign-in", () => {
    expect(acpChatAgentState({ installed: false, available: false })).toBe("not-installed")
    expect(acpChatAgentState({ installed: true, available: false })).toBe("signed-out")
    expect(acpChatAgentState({ installed: true, available: true })).toBe("ready")
    expect(acpChatAgentState({ installed: true, available: true, unverified: true })).toBe("unverified")
    expect(isAcpChatAgentSelectable({ state: "unverified" })).toBe(true)
    expect(isAcpChatAgentSelectable({ state: "signed-out" })).toBe(false)
    expect(isAcpChatAgentSelectable({ state: "not-installed" })).toBe(false)
  })

  it("an acp:<id> provider is a chat provider id, the others are not", () => {
    expect(isChatProviderId("acp:grok")).toBe(true)
    expect(isChatProviderId("acp:antigravity")).toBe(true)
    expect(isChatProviderId("acp:Bad Id")).toBe(false)
    expect(isChatProviderId("grok")).toBe(false)
  })

  it("only an agent that can run now is selectable, and it can be the default for new work", () => {
    const agents = [
      { id: "acp:grok", label: "Grok", state: "ready" as const, available: true, detail: null },
      { id: "acp:antigravity", label: "Antigravity", state: "not-installed" as const, available: false, detail: "not installed" },
      { id: "opencode", label: "OpenCode", state: "ready" as const, available: true, detail: null },
    ]
    // OpenCode and Qwen Code are counted through the built-in providers, never twice.
    expect(getSelectableChatProviderIds(snapshot(agents))).toEqual(["acp:grok"])
    expect(resolveChatProviderForNewWork("acp:grok", snapshot(agents))).toBe("acp:grok")
    expect(resolveChatProviderForNewWork("acp:antigravity", snapshot(agents))).toBe("acp:grok")
    expect(getSelectableChatProviderIds(snapshot(undefined))).toEqual([])
  })
})
