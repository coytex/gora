import { beforeEach, describe, expect, it, vi } from "vitest"
import type { SubagentCatalogEntry } from "../../../../shared/subagent-selection"

/** project_tasks create with `agent`: defaults from the agent, explicit wins, off refuses, the id is persisted. */
const state = vi.hoisted(() => ({ created: [] as any[], mode: "auto" as "off" | "auto" | "manual", rows: [] as any[], catalog: null as any }))
vi.mock("../../db", () => ({ chats: {}, projects: {}, subChats: {}, getDatabase: () => ({}) }))
vi.mock("ai", () => ({ tool: (definition: any) => definition }))
vi.mock("../git", () => ({ applyIntegration: vi.fn(), previewIntegration: vi.fn() }))
vi.mock("../../runs/registry", () => ({ getRunRegistry: () => ({ activeForSubChat: () => null }) }))
vi.mock("../../models/config", () => ({ resolvePurpose: vi.fn(async () => null) }))
vi.mock("../../subagents/catalog", () => ({ getSubagentCatalog: vi.fn(async () => state.catalog) }))
vi.mock("../../gora-agents/project-mode", () => ({ getProjectAgentMode: () => state.mode }))
vi.mock("../../gora-agents/store", async (original) => {
  const actual = await original<typeof import("../../gora-agents/store")>()
  return {
    ...actual,
    findAgentRow: (ref: string) => state.rows.find((row) => row.id === ref || row.slug === ref) ?? null,
    listAgents: () => state.rows.filter((row) => !row.archivedAt).map(actual.toView),
  }
})
vi.mock("../repository", () => ({
  createProjectTask: vi.fn(async (input: any) => {
    state.created.push(input)
    return { created: true, scopeWarnings: [], task: { id: "t1", title: input.title, status: "queued", provider: input.provider, model: input.model ?? null, effort: input.effort ?? null, agentId: input.agentId ?? null, mode: input.mode ?? "agent", scopePaths: [], report: null, lastError: null, taskChatId: "task-chat" } }
  }),
  getOrchestratorSubChat: () => ({ provider: "claude-code", model: "opus" }),
  getProjectChat: (id: string) => id === "project-chat" ? { id: "project-chat", projectId: "project" } : null,
  getTask: vi.fn(), getTaskByChat: vi.fn(), getTaskByIdempotencyKey: () => null, listTasks: () => [], updateTask: vi.fn(),
}))
vi.mock("../runner", () => ({
  projectTaskRunner: {
    enqueue: vi.fn(), whenIdle: vi.fn(async () => {}), queueInfo: vi.fn(async () => null),
    slotsFor: vi.fn(async () => ({ project: { running: 0, queued: 0, limit: 8, free: 8 }, engines: [] })),
    validateModel: vi.fn(async (_p: string, model: string | null) => ({ status: "unchecked", model, reason: "offline" })),
  },
}))
vi.mock("../execution-view", () => ({
  getTaskExecutionView: (task: any) => ({ ...task, execution: { currentRunId: null, activeRunIds: [], reportIsCurrent: false } }),
  getTaskExecutionViews: (tasks: any[]) => tasks,
}))

import { runProjectTasksTool } from "../tools"

function entry(overrides: Partial<SubagentCatalogEntry> & Pick<SubagentCatalogEntry, "id">): SubagentCatalogEntry {
  return { label: overrides.id, codingSubagentSupported: true, configured: true, available: true, detail: null, modelSource: "runtime", models: [], supportsProviderDefault: true, defaultModelId: null, allowsCustomModel: false, stale: false, ...overrides }
}
const row = (over: Record<string, unknown>) => ({
  id: "id-x", slug: "x", name: "X", description: "", icon: null, color: null, systemPrompt: "p", skills: "[]", specialization: null,
  engine: null, model: null, effort: null, tools: "{}", kind: "user", builtinKey: null, sortOrder: 1, archivedAt: null, revision: 1, createdAt: new Date(), updatedAt: new Date(), ...over,
})
const context = { chatId: "project-chat", subChatId: "main" }
const create = (input: Record<string, unknown>) => runProjectTasksTool({ action: "create", title: "Review it", objective: "Review the diff", ...input }, context) as Promise<any>

beforeEach(() => {
  state.created = []
  state.mode = "auto"
  state.catalog = {
    providers: [
      entry({ id: "claude-code", label: "Claude Code", kind: "subscription", models: ["opus", "sonnet"].map((id) => ({ id, name: id, efforts: ["low", "medium", "high"] })) }),
      entry({ id: "codex", label: "Codex", kind: "subscription", models: ["low", "medium", "high"].map((effort) => ({ id: `gpt-6-luna[${effort}]`, name: "GPT-6 Luna" })), defaultModelId: "gpt-6-luna[medium]" }),
    ],
  }
  state.rows = [
    row({ id: "a-review", slug: "reviewer", name: "Reviewer", engine: "codex", model: "gpt-6-luna", effort: "high", tools: JSON.stringify({ readonly: true }) }),
    row({ id: "a-plain", slug: "plain", name: "Plain" }),
    row({ id: "a-gone", slug: "gone", name: "Gone", archivedAt: new Date() }),
  ]
})

describe("project_tasks create with an agent", () => {
  it("takes the agent's engine, model and effort, runs read-only agents in plan mode, and stores the agent id", async () => {
    const result = await create({ agent: "reviewer" })
    expect(result).toMatchObject({ ok: true })
    expect(state.created[0]).toMatchObject({ provider: "codex", model: "gpt-6-luna[high]", effort: "high", agentId: "a-review", mode: "plan" })
    expect(result.task.agent).toBe("reviewer")
  })

  it("accepts the agent's id as well as its slug", async () => {
    expect(await create({ agent: "a-review" })).toMatchObject({ ok: true })
    expect(state.created[0].agentId).toBe("a-review")
  })

  it("an explicit provider, model, effort or mode wins over the agent's", async () => {
    expect(await create({ agent: "reviewer", provider: "claude-code", model: "sonnet", effort: "low", mode: "agent" })).toMatchObject({ ok: true })
    expect(state.created[0]).toMatchObject({ provider: "claude-code", model: "sonnet", effort: "low", mode: "agent", agentId: "a-review" })
  })

  it("an agent without an engine leaves the usual default engine, and no agent leaves agentId empty", async () => {
    expect(await create({ agent: "plain" })).toMatchObject({ ok: true })
    expect(state.created[0]).toMatchObject({ provider: "claude-code", agentId: "a-plain", mode: "agent" })
    expect(await create({ idempotencyKey: "two" })).toMatchObject({ ok: true })
    expect(state.created[1].agentId).toBeNull()
  })

  it("is refused with a clear message when system agents are off in the project, and creates nothing", async () => {
    state.mode = "off"
    const result = await create({ agent: "reviewer" })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/выключены|are off in this project/)
    expect(state.created).toEqual([])
    expect(await create({ idempotencyKey: "plain-model" })).toMatchObject({ ok: true })
  })

  it("refuses an unknown or removed agent and lists the available ones", async () => {
    for (const agent of ["nobody", "gone"]) {
      const result = await create({ agent })
      expect(result.ok).toBe(false)
      expect(result.error).toContain("reviewer, plain")
    }
    expect(state.created).toEqual([])
  })

  it("manual mode accepts an agent (the owner named it) and one bad task of a plan creates nothing", async () => {
    state.mode = "manual"
    expect(await create({ agent: "reviewer" })).toMatchObject({ ok: true })
    state.created = []
    const plan = await runProjectTasksTool({ action: "create", tasks: [
      { title: "A", objective: "a", agent: "reviewer", idempotencyKey: "a" },
      { title: "B", objective: "b", agent: "nobody", idempotencyKey: "b" },
    ] }, context) as any
    expect(plan.ok).toBe(false)
    expect(plan.problems[0].key).toBe("b")
    expect(state.created).toEqual([])
  })
})
