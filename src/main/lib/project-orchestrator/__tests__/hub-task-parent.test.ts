import { beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ hub: true, tasks: null as null | { provider: string; modelId: string | null } }))
vi.mock("../../life/mcp-server", async (orig) => ({ ...(await orig<object>()), isHubChat: () => state.hub }))
vi.mock("../../models/config", async (orig) => ({
  ...(await orig<object>()),
  readModelsConfig: () => ({ purposes: state.tasks ? { tasks: { provider: state.tasks.provider, model: state.tasks.modelId, effort: "normal" } } : {} }),
  resolvePurpose: async () => state.tasks,
}))
const { hubTaskParent } = await import("../subagent-bridge")

const context = { parent: { chatId: "hub" }, provider: "kimi", model: "k3" }
beforeEach(() => { state.hub = true; state.tasks = null })

describe("the engine a Task from the Hub's turn inherits", () => {
  it("is the engine the Hub runs on when Settings name none", async () => {
    expect(await hubTaskParent(context)).toEqual({ provider: "kimi", model: "k3" })
    expect(await hubTaskParent({ ...context, model: null })).toEqual({ provider: "kimi" })
  })
  it("is Settings → «Новые задачи» when the owner set one", async () => {
    state.tasks = { provider: "codex", modelId: "gpt-6" }
    expect(await hubTaskParent(context)).toEqual({ provider: "codex", model: "gpt-6" })
    state.tasks = { provider: "claude-code", modelId: null }
    expect(await hubTaskParent(context)).toEqual({ provider: "claude-code" })
  })
  it("is nothing outside the Hub, so the usual order applies", async () => {
    state.hub = false
    expect(await hubTaskParent(context)).toBeNull()
  })
})
