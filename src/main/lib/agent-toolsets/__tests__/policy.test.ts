import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { DEFAULT_AGENT_SPEND_GUARD, DEFAULT_AGENT_TOOLSET_POLICY, type AgentToolsetPolicy } from "../../../../shared/agent-toolsets"
import { HUB_EXCLUDED_BUILTINS, POLICY_GATED_BUILTINS } from "../../../../shared/builtin-mcp"
import { mcpPolicyKey } from "../../../../shared/mcp-policy"
import { allowedBuiltinNames, builtinFingerprint, builtinPolicyRef } from "../../agent-mcp/builtin-policy"
import { McpPolicyStore, setMcpPolicyStoresForTests } from "../../mcp-policy/store"
import { defaultMcpScopePort, setAgentToolsetsForTests } from "../instance"
import { AGENT_TOOLSETS_KV_KEY, createAgentToolsets } from "../policy"

let dir: string
let store: McpPolicyStore
let memory: Map<string, string>

const toolsets = () => createAgentToolsets({
  kv: { get: (key) => memory.get(key) ?? null, set: (key, value) => { memory.set(key, value) } },
  mcp: defaultMcpScopePort,
})
const policy = (over: Partial<AgentToolsetPolicy> = {}): AgentToolsetPolicy => ({ ...DEFAULT_AGENT_TOOLSET_POLICY, ...over })
const mcpEntry = async (name: string) => (await store.load()).servers[mcpPolicyKey(builtinPolicyRef(name))]

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gora-toolsets-"))
  store = new McpPolicyStore(join(dir, "mcp-policy.json"))
  setMcpPolicyStoresForTests({ policy: store, credentials: {} as never })
  memory = new Map()
})
afterEach(() => {
  setMcpPolicyStoresForTests(null)
  setAgentToolsetsForTests(null)
  rmSync(dir, { recursive: true, force: true })
})

describe("toolset policy: defaults and the Gora sets", () => {
  it("keeps today's behaviour with nothing stored: every set on everywhere it worked, the guard and defaults are the contract's", async () => {
    const t = toolsets()
    expect(t.guard()).toEqual(DEFAULT_AGENT_SPEND_GUARD)
    expect(t.defaults()).toEqual({ image: null, video: null, speech: null, music: null, sfx: null, transcribe: null })
    for (const id of ["studio-image", "studio-video", "media-process"] as const) {
      expect(await t.decide(id, { hub: false, projectPath: "/p" })).toBe(true)
      expect(await t.decide(id, { hub: true, projectPath: null })).toBe(true)
    }
    expect(await t.decide("browser", { hub: true, projectPath: null })).toBe(true)
    expect(await t.decide("decisions", { hub: false, projectPath: "/p" })).toBe(true)
    expect(await t.decide("blender", { hub: false, projectPath: "/p" })).toBe(true)
    // Blender never worked in the main chat and cannot be turned on there.
    expect(await t.decide("blender", { hub: true, projectPath: null })).toBe(false)
  })

  it("applies enabled, the selected projects and the main-chat switch", async () => {
    const t = toolsets()
    await t.update({ policies: { "studio-image": policy({ projects: "selected", projectPaths: ["/a"], hub: false }) } })
    expect(t.decideGora("studio-image", { hub: false, projectPath: "/a" })).toBe(true)
    expect(t.decideGora("studio-image", { hub: false, projectPath: "/b" })).toBe(false)
    expect(t.decideGora("studio-image", { hub: false, projectPath: null })).toBe(false)
    expect(t.decideGora("studio-image", { hub: true, projectPath: null })).toBe(false)
    await t.update({ policies: { "studio-image": policy({ enabled: false }) } })
    expect(await t.decide("studio-image", { hub: false, projectPath: "/a" })).toBe(false)
    // the others are untouched
    expect(t.decideGora("studio-video", { hub: false, projectPath: "/a" })).toBe(true)
  })

  it("stores through kv `agent_toolsets` and survives a corrupt value by falling back to the defaults", async () => {
    const t = toolsets()
    await t.update({ guard: { approveAboveUsd: 2, monthlyCapUsd: 50 }, defaults: { image: "fal:fal-ai/flux/dev", video: null, speech: null, music: null, sfx: null, transcribe: null } })
    expect(JSON.parse(memory.get(AGENT_TOOLSETS_KV_KEY)!)).toMatchObject({ guard: { approveAboveUsd: 2, monthlyCapUsd: 50 }, defaults: { image: "fal:fal-ai/flux/dev" } })
    expect(toolsets().guard()).toEqual({ approveAboveUsd: 2, monthlyCapUsd: 50 })
    memory.set(AGENT_TOOLSETS_KV_KEY, "{not json")
    expect(toolsets().guard()).toEqual(DEFAULT_AGENT_SPEND_GUARD)
    memory.set(AGENT_TOOLSETS_KV_KEY, JSON.stringify({ policies: { "studio-image": { enabled: "yes" } }, guard: { approveAboveUsd: -1 } }))
    expect(toolsets().decideGora("studio-image", { hub: false, projectPath: "/p" })).toBe(true)
    expect(toolsets().guard()).toEqual(DEFAULT_AGENT_SPEND_GUARD)
  })

  it("never lets a set that is not hub-capable claim the main chat", async () => {
    const t = toolsets()
    await t.update({ policies: { blender: policy({ hub: true }) } })
    expect((await t.policy("blender")).hub).toBe(false)
    expect(await t.decide("blender", { hub: true, projectPath: null })).toBe(false)
  })
})

describe("toolset policy: MCP sets write through to the MCP policy", () => {
  it("writes the scope of the built-in server, and decide() follows it", async () => {
    const t = toolsets()
    await t.update({ policies: { blender: policy({ projects: "selected", projectPaths: ["/a", "/a", "/c"] }) } })
    expect(await mcpEntry("blender")).toMatchObject({ scope: "projects", projects: ["/a", "/c"], auth: "shared" })
    expect(await t.decide("blender", { hub: false, projectPath: "/a" })).toBe(true)
    expect(await t.decide("blender", { hub: false, projectPath: "/b" })).toBe(false)
    expect(await t.policy("blender")).toMatchObject({ enabled: true, projects: "selected", projectPaths: ["/a", "/c"] })

    await t.update({ policies: { blender: policy({ enabled: false }) } })
    expect(await mcpEntry("blender")).toMatchObject({ scope: "projects", projects: [] })
    expect(await t.decide("blender", { hub: false, projectPath: "/a" })).toBe(false)
    expect(await t.policy("blender")).toMatchObject({ enabled: false })

    await t.update({ policies: { blender: policy() } })
    expect(await mcpEntry("blender")).toMatchObject({ scope: "global" })
    expect(await t.decide("blender", { hub: false, projectPath: "/zzz" })).toBe(true)
  })

  it("the browser set owns both servers; a change made in Settings → MCP shows in the set", async () => {
    const t = toolsets()
    await t.update({ policies: { browser: policy({ enabled: false }) } })
    expect(await mcpEntry("interix")).toMatchObject({ scope: "projects", projects: [] })
    expect(await mcpEntry("scrapling")).toMatchObject({ scope: "projects", projects: [] })
    await store.update((file) => { file.servers[mcpPolicyKey(builtinPolicyRef("interix"))] = { scope: "projects", projects: ["/x"], auth: "shared" } })
    expect(await t.policy("browser")).toMatchObject({ enabled: true, projects: "selected", projectPaths: ["/x"] })
    expect(await t.decide("browser", { hub: false, projectPath: "/x" })).toBe(true)
    expect(await t.decide("browser", { hub: false, projectPath: "/y" })).toBe(false)
  })

  it("keeps the stored auth mode of a server when the scope changes", async () => {
    await store.update((file) => { file.servers[mcpPolicyKey(builtinPolicyRef("decisions"))] = { scope: "global", projects: [], auth: "per-project" } })
    await toolsets().update({ policies: { decisions: policy({ projects: "selected", projectPaths: ["/a"] }) } })
    expect(await mcpEntry("decisions")).toMatchObject({ scope: "projects", auth: "per-project" })
  })

  it("an MCP set is off in the main chat when its switch is off, even though its scope is global", async () => {
    const t = toolsets()
    expect(await t.decide("decisions", { hub: true, projectPath: null })).toBe(true)
    await t.update({ policies: { decisions: policy({ hub: false }) } })
    expect(await t.decide("decisions", { hub: true, projectPath: null })).toBe(false)
    expect(await t.decide("decisions", { hub: false, projectPath: "/p" })).toBe(true)
  })
})

describe("built-in MCP policy: the gated set and the hub-excluded set", () => {
  it("gates all four built-ins and excludes only Blender from the main chat", () => {
    expect([...POLICY_GATED_BUILTINS].sort()).toEqual(["blender", "decisions", "interix", "scrapling"])
    expect([...HUB_EXCLUDED_BUILTINS]).toEqual(["blender"])
  })

  it("by default nothing changes: every built-in in a project chat, all but Blender in the main chat", async () => {
    setAgentToolsetsForTests(toolsets())
    const names = ["interix", "scrapling", "decisions", "blender"]
    expect([...(await allowedBuiltinNames(names, "/p"))].sort()).toEqual(["blender", "decisions", "interix", "scrapling"])
    expect([...(await allowedBuiltinNames(names, null, { hub: true }))].sort()).toEqual(["decisions", "interix", "scrapling"])
  })

  it("the policy gates interix, scrapling and decisions in projects and in the main chat", async () => {
    const t = toolsets()
    setAgentToolsetsForTests(t)
    await t.update({ policies: { browser: policy({ projects: "selected", projectPaths: ["/a"], hub: false }), decisions: policy({ enabled: false }) } })
    const names = ["interix", "scrapling", "decisions", "blender"]
    expect([...(await allowedBuiltinNames(names, "/a"))].sort()).toEqual(["blender", "interix", "scrapling"])
    expect([...(await allowedBuiltinNames(names, "/b"))].sort()).toEqual(["blender"])
    expect([...(await allowedBuiltinNames(names, null, { hub: true }))]).toEqual([])
  })

  it("the fingerprint still carries Blender's project folder and nothing of the other built-ins", () => {
    expect(builtinFingerprint([
      { name: "interix", env: [] }, { name: "decisions" },
      { name: "blender", env: [{ name: "GORA_BLENDER_PROJECT_DIR", value: "/p" }] },
    ])).toBe(":blender:/p")
    expect(builtinFingerprint([{ name: "interix" }, { name: "scrapling" }])).toBe("")
  })
})
