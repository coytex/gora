import { describe, expect, it, vi } from "vitest"
import { agentBrief } from "../agent-types"

vi.mock("../../trpc/routers/agent-utils", async (original) => ({ ...(await original<object>()), loadAgent: vi.fn(async (name: string) => name === "reviewer" ? { name, description: "d", prompt: "Review it", tools: ["Read", "Grep"], disallowedTools: ["Bash"], model: "sonnet", readonly: true } : null) }))
vi.mock("../../plugins", () => ({ discoverInstalledPlugins: async () => [], getPluginComponentPaths: () => ({ agents: "" }) }))
vi.mock("../../trpc/routers/claude-settings", () => ({ getEnabledPlugins: async () => [] }))

describe("agent definitions in a Task child", () => {
  it("carry the file's model, tools and read-only flag", async () => {
    const { agentDefinition } = await import("../agent-types")
    expect(await agentDefinition("reviewer", "/p")).toEqual({ name: "reviewer", prompt: "Review it", tools: ["Read", "Grep"], disallowedTools: ["Bash"], model: "sonnet", readonly: true })
    expect(await agentDefinition("nobody", "/p")).toBeNull()
  })

  it("the brief says the limits in words for every engine", () => {
    const brief = agentBrief({ name: "reviewer", prompt: "Review it", tools: ["Read", "Grep"], disallowedTools: ["Bash"], readonly: true })
    expect(brief).toMatch(/^Review it\n\nUse only these tools: Read, Grep\.\nNever use these tools: Bash\.\nYou are read-only/)
    expect(agentBrief({ name: "x", prompt: "Plain", readonly: false })).toBe("Plain")
  })
})
