import { beforeEach, describe, expect, it, vi } from "vitest"
import { createAgentsDb } from "./fixture"

const fixture = vi.hoisted(() => ({ db: null as any, sqlite: null as any, mode: "auto" as "off" | "auto" | "manual", fileTypes: [] as Array<{ name: string }> }))
vi.mock("../../db", async () => ({ ...(await import("../../db/schema")), getDatabase: () => fixture.db, getSqlite: () => fixture.sqlite, isDatabaseOpen: () => true }))
vi.mock("../../i18n", async () => {
  const { catalogs } = await import("../../../../shared/i18n/catalogs")
  const { createTranslator } = await import("../../../../shared/i18n")
  const translate = createTranslator(catalogs)
  return { tm: (key: string, params?: any) => translate("en", key, params), tmIn: (l: any, key: string, params?: any) => translate(l, key, params) }
})
vi.mock("../../subagents/agent-types", () => ({ configuredAgentTypes: async () => fixture.fileTypes }))
vi.mock("../project-mode", () => ({ getProjectAgentMode: () => fixture.mode, setProjectAgentMode: vi.fn() }))
vi.mock("../../trpc", () => ({ createHeadlessContext: vi.fn() }))
vi.mock("../../runs/registry", () => ({ getRunRegistry: vi.fn(), hashRunRequest: vi.fn() }))

import { applyAgentDefaults, delegationModeForChat, resolveSubagentAgent, resolveTaskAgent, systemAgentTypes } from "../delegation"
import { archiveAgent, createAgent, getAgent } from "../store"
import { systemAgentSelection } from "../../project-orchestrator/subagent-bridge"

beforeEach(() => {
  const made = createAgentsDb()
  fixture.db = made.db
  fixture.sqlite = made.sqlite
  fixture.mode = "auto"
  fixture.fileTypes = []
  made.sqlite.exec(`INSERT INTO projects(id,name,path) VALUES('p','P','/tmp/p'),('home','Agents','/tmp/agents-home');
    INSERT INTO chats(id,project_id,kind) VALUES('main','p','project'),('task','p','workspace'),('hub','home','hub'),('agentchat','home','agent')`)
})

describe("which chats may use system agents", () => {
  it("projects follow their setting; the Home chat and agent chats are always allowed", () => {
    expect(delegationModeForChat("main")).toBe("auto")
    fixture.mode = "off"
    expect(delegationModeForChat("main")).toBe("off")
    expect(delegationModeForChat("task")).toBe("off")
    expect(delegationModeForChat("hub")).toBe("auto")
    expect(delegationModeForChat("agentchat")).toBe("auto")
    expect(delegationModeForChat("missing")).toBe("off")
  })

  it("lists the agents with engine, specialization and skills, none while the project has them off", () => {
    createAgent({ name: "Deep", description: "d", skills: ["s1"], tools: { readonly: true }, systemPrompt: "", engine: "codex", model: "m", effort: "high" })
    const types = systemAgentTypes("main")
    const deep = types.find((type) => type.name === "deep")!
    expect(deep).toMatchObject({ source: "system-agent", engine: "codex", model: "m", effort: "high", skills: ["s1"], readonly: true })
    expect(types.map((type) => type.name)).toContain("architect")
    archiveAgent(getAgent("architect")!.id)
    expect(systemAgentTypes("main").map((type) => type.name)).not.toContain("architect")
    fixture.mode = "off"
    expect(systemAgentTypes("main")).toEqual([])
    expect(systemAgentTypes("hub").length).toBeGreaterThan(0)
  })
})

describe("Task subagent_type that names a system agent", () => {
  it("is not a system agent for unknown names, archived agents and the file agent types", () => {
    expect(resolveSubagentAgent("explore", "main")).toBeNull()
    expect(resolveSubagentAgent("some-file-agent", "main")).toBeNull()
    archiveAgent(getAgent("tester")!.id)
    expect(resolveSubagentAgent("tester", "main")).toBeNull()
  })

  it("resolves for a project that allows it and is refused with a clear message when it is off", () => {
    expect(resolveSubagentAgent("architect", "main")).toMatchObject({ agent: { slug: "architect" } })
    fixture.mode = "off"
    expect(resolveSubagentAgent("architect", "main")).toMatchObject({ error: expect.stringMatching(/off in this project/) })
    expect(resolveSubagentAgent("architect", "agentchat")).toMatchObject({ agent: { slug: "architect" } })
  })

  it("the selection takes the agent's engine, model and effort unless the Task names its own", async () => {
    createAgent({ name: "Deep", description: "", skills: [], tools: {}, systemPrompt: "", engine: "codex", model: "gpt-x", effort: "high" })
    expect(await systemAgentSelection("deep", "main", {})).toMatchObject({ agent: { slug: "deep" }, explicit: { provider: "codex", model: "gpt-x", effort: "high" } })
    const own = await systemAgentSelection("deep", "main", { provider: "kimi" })
    expect(own.explicit).toEqual({ provider: "kimi" })
    const model = await systemAgentSelection("deep", "main", { model: "mine" })
    expect(model.explicit).toMatchObject({ provider: "codex", model: "mine", effort: "high" })
    expect(await systemAgentSelection("explore", "main", { provider: "kimi" })).toEqual({ agent: null, explicit: { provider: "kimi" } })
    fixture.mode = "off"
    await expect(systemAgentSelection("deep", "main", {})).rejects.toThrow(/off in this project/)
  })

  it("with agents off, a file agent type of the same name keeps working as before", async () => {
    fixture.mode = "off"
    fixture.fileTypes = [{ name: "Architect" }]
    expect(await systemAgentSelection("architect", "main", { provider: "kimi" }, "/tmp/p")).toEqual({ agent: null, explicit: { provider: "kimi" } })
    fixture.fileTypes = []
    await expect(systemAgentSelection("architect", "main", {}, "/tmp/p")).rejects.toThrow(/off in this project/)
  })
})

describe("task and agent defaults", () => {
  it("resolveTaskAgent follows the mode and the roster", () => {
    expect(resolveTaskAgent("architect", "p")).toMatchObject({ ok: true })
    expect(resolveTaskAgent("architect", "p", "off")).toMatchObject({ ok: false })
    const unknown = resolveTaskAgent("nobody", "p")
    expect(unknown).toMatchObject({ ok: false, error: expect.stringContaining("architect") })
  })

  it("applyAgentDefaults keeps what the caller named", () => {
    const agent = { engine: "codex", model: "m", effort: "high", tools: { readonly: true } }
    expect(applyAgentDefaults({}, agent)).toEqual({ provider: "codex", model: "m", effort: "high", mode: "plan" })
    expect(applyAgentDefaults({ provider: "kimi", effort: "low" }, agent)).toEqual({ provider: "kimi", effort: "low", mode: "plan" })
    expect(applyAgentDefaults({ mode: "agent" }, agent)).toMatchObject({ mode: "agent" })
    expect(applyAgentDefaults({}, { engine: null, model: null, effort: null, tools: {} })).toEqual({})
  })
})
