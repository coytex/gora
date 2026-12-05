/** The owner's agent types for every engine's Task tool: user, project and enabled-plugin definitions. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

let home: string
const enabled = vi.hoisted(() => ({ list: [] as string[] }))
vi.mock("../../trpc/routers/claude-settings", () => ({ getEnabledPlugins: async () => enabled.list }))

const agent = (name: string, description: string, body: string) => `---\nname: ${name}\ndescription: ${description}\n---\n${body}`

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "gora-agent-types-"))
  vi.stubEnv("HOME", home)
  vi.resetModules()
  enabled.list = ["mp:kit"]
  mkdirSync(join(home, ".claude/agents"), { recursive: true })
  writeFileSync(join(home, ".claude/agents/mine.md"), agent("mine", "My agent", "Do it my way"))
  const root = join(home, ".claude/plugins/cache/mp/kit/1.0.0")
  mkdirSync(join(root, "agents"), { recursive: true })
  mkdirSync(join(root, ".claude-plugin"), { recursive: true })
  writeFileSync(join(root, "agents/critic.md"), agent("critic", "A critic", "Be harsh"))
  writeFileSync(join(home, ".claude/plugins/installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "kit@mp": [{ scope: "user", installPath: root, version: "1.0.0" }] } }))
})
afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }) })

describe("configured agent types", () => {
  it("lists user and enabled-plugin agents, without the built-ins, and a plugin's agent leaves with its plugin", async () => {
    const { configuredAgentTypes } = await import("../agent-types")
    expect((await configuredAgentTypes(null)).map((item) => [item.name, item.source]).sort()).toEqual([["critic", "plugin"], ["mine", "user"]])
    enabled.list = []
    expect((await configuredAgentTypes(null)).map((item) => item.name)).toEqual(["mine"])
  })

  it("gives the definition's instructions to a Task of that type, on any engine, and none for a built-in or an unknown name", async () => {
    const { agentInstructions } = await import("../agent-types")
    expect(await agentInstructions("critic", null)).toBe("Be harsh")
    expect(await agentInstructions("mine", null)).toBe("Do it my way")
    expect(await agentInstructions("explore", null)).toBeNull()
    expect(await agentInstructions("nonexistent", null)).toBeNull()
  })
})
