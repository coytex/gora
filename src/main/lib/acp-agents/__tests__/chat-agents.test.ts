import { beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  availability: {} as Record<string, { installed: boolean; available: boolean; unverified: boolean; detail: string | null }>,
  caps: {} as Record<string, unknown>,
  custom: [] as unknown[],
}))
vi.mock("../availability", () => ({
  specAvailability: (spec: { id: string }) => state.availability[spec.id] ?? { installed: false, available: false, unverified: false, reason: "runtime-missing", auth: "unknown", detail: `${spec.id} is not installed.` },
}))
vi.mock("../capabilities", () => ({ readAcpCaps: (id: string) => state.caps[id] ?? null }))
vi.mock("../../custom-acp-agents", () => ({ listCodingAcpAgents: () => ({ custom: state.custom, local: [] }) }))

import { cachedAcpModels, listChatAcpAgents } from "../chat-agents"

beforeEach(() => { state.availability = {}; state.caps = {}; state.custom = [] })

describe("ACP agents a chat can run on", () => {
  it("lists the four registry agents with their install and sign-in state, whether or not OpenRouter is set up", () => {
    state.availability = {
      opencode: { installed: true, available: true, unverified: false, detail: null },
      qwen: { installed: true, available: false, unverified: false, detail: "Qwen Code is not signed in." },
      grok: { installed: true, available: true, unverified: true, detail: "Grok sign-in was not verified yet." },
    }
    const agents = listChatAcpAgents({ openRouter: false })
    expect(agents.map((agent) => [agent.providerId, agent.state])).toEqual([
      ["opencode", "ready"], ["qwen", "signed-out"], ["acp:antigravity", "not-installed"], ["acp:grok", "unverified"],
    ])
    expect(agents.find((agent) => agent.providerId === "acp:grok")).toMatchObject({ kind: "spec", brand: "grok", available: true })
    expect(agents.find((agent) => agent.providerId === "acp:antigravity")).toMatchObject({ brand: "antigravity", available: false, detail: "antigravity is not installed." })
  })

  it("adds the owner's own enabled agents (not the registry's, not a local-model wrapper) with no brand", () => {
    state.custom = [
      { providerId: "acp:my-agent", label: "My agent", template: null, enabled: true, installed: true, available: true, detail: null },
      { providerId: "acp:grok", label: "Grok", template: "acp-spec", enabled: true, installed: true, available: true, detail: null },
      { providerId: "acp:off", label: "Off", template: null, enabled: false, installed: true, available: false, detail: "disabled" },
      { providerId: "acp:broken", label: "Broken", template: null, enabled: true, installed: false, available: false, detail: "command not found" },
    ]
    const own = listChatAcpAgents({ openRouter: true }).filter((agent) => agent.kind === "custom")
    expect(own.map((agent) => [agent.providerId, agent.state, agent.brand])).toEqual([["acp:my-agent", "ready", ""], ["acp:broken", "not-installed", ""]])
  })

  it("carries the models the agent listed last, each with its own levels, else the agent's thought levels", () => {
    state.caps["acp:grok"] = {
      defaultModelId: "grok-build",
      reasoning: { levels: ["low", "high"], defaultLevel: "high", ultra: null },
      models: [
        { id: "grok-build", name: "Grok Build", reasoning: { levels: ["low", "medium", "high", "xhigh"], defaultLevel: "high", ultra: null } },
        { id: "grok-fast", name: "" },
      ],
    }
    const { models, defaultModelId } = cachedAcpModels("acp:grok")
    expect(defaultModelId).toBe("grok-build")
    expect(models[0]).toMatchObject({ id: "grok-build", name: "Grok Build", reasoning: { levels: ["low", "medium", "high", "xhigh"] } })
    expect(models[1]).toMatchObject({ id: "grok-fast", name: "grok-fast", reasoning: { levels: ["low", "high"] } })
    expect(cachedAcpModels("acp:unknown")).toEqual({ models: [], defaultModelId: null })
  })
})
