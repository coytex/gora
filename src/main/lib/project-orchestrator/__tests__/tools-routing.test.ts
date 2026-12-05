import { beforeEach, describe, expect, it, vi } from "vitest"
import type { SubagentCatalog, SubagentCatalogEntry } from "../../../../shared/subagent-selection"
import { emptyRoutingPolicy, type EffectiveRoutingPolicy } from "../../../../shared/subagent-routing"

/**
 * project_tasks under the owner's routing policy: a named engine the policy forbids is refused with the allowed ones, an unnamed one is
 * chosen inside the rules (priorities per kind, the ceiling), retry and a follow-up that names an engine go through the same gate.
 */
const state = vi.hoisted(() => ({
  created: [] as any[],
  retried: [] as any[],
  reassigned: [] as any[],
  sent: [] as any[],
  tasks: [] as any[],
  catalog: null as any,
  policy: null as any,
  orchestratorEngine: { provider: "kimi", model: null as string | null },
}))
vi.mock("../../db", () => ({ chats: {}, projects: {}, subChats: {}, getDatabase: () => ({}) }))
vi.mock("ai", () => ({ tool: (definition: any) => definition }))
vi.mock("../git", () => ({ applyIntegration: vi.fn(), previewIntegration: vi.fn() }))
vi.mock("../../runs/registry", () => ({ getRunRegistry: () => ({ activeForSubChat: () => null }) }))
vi.mock("../../models/config", () => ({ resolvePurpose: vi.fn(async () => null) }))
vi.mock("../../subagents/routing-store", () => ({
  getEffectiveRoutingPolicy: () => state.policy,
  readProfileOverrides: () => null,
  projectIdOfChat: () => "project",
}))
vi.mock("../../subagents/catalog", () => ({
  getSubagentCatalog: vi.fn(async (input?: { provider?: string }) => {
    const catalog = state.catalog as SubagentCatalog
    return input?.provider ? { providers: catalog.providers.filter(entry => entry.id === input.provider) } : catalog
  }),
}))
vi.mock("../repository", () => ({
  createProjectTask: vi.fn(async (input: any) => {
    state.created.push(input)
    return { created: true, scopeWarnings: [], task: { id: "new", orchestratorChatId: "project-chat", title: input.title, status: "queued", provider: input.provider, model: input.model ?? null, effort: input.effort ?? null, mode: "agent", scopePaths: [], report: null, lastError: null, taskChatId: "task-chat" } }
  }),
  getOrchestratorSubChat: () => state.orchestratorEngine,
  getProjectChat: (id: string) => id === "project-chat" ? { id: "project-chat", projectId: "project" } : null,
  getSubChatEngine: (task: any) => ({ provider: task.provider, model: task.model ?? null }),
  getTask: (id: string) => state.tasks.find(task => task.id === id) ?? null,
  getTaskByChat: vi.fn(),
  getTaskByIdempotencyKey: () => null,
  listTasks: () => state.tasks,
  updateTask: vi.fn(),
}))
vi.mock("../attention-marks", () => ({ isTaskCancelledByAgent: () => false, markTaskCancelledByAgent: () => {} }))
vi.mock("../runner", () => ({
  projectTaskRunner: {
    enqueue: vi.fn(),
    whenIdle: vi.fn(async () => {}),
    queueInfo: vi.fn(async () => null),
    slotsFor: vi.fn(async () => ({ project: { running: 0, queued: 0, limit: 8, free: 8 }, engines: [] })),
    validateModel: vi.fn(async (_provider: string, model: string | null) => ({ status: "unchecked", model, reason: "offline" })),
    retryTask: vi.fn(async (taskId: string, engine?: any, options?: any) => {
      state.retried.push({ taskId, engine, options })
      return { ...state.tasks.find(item => item.id === taskId), ...(engine ?? {}), status: "queued", lastError: null }
    }),
    switchTaskEngine: vi.fn(async (taskId: string, engine: any) => { state.reassigned.push({ taskId, engine }) }),
    sendToTask: vi.fn(async (taskId: string, message: string) => { state.sent.push({ taskId, message }); return state.tasks.find(item => item.id === taskId) }),
  },
}))
vi.mock("../execution-view", () => ({
  getTaskExecutionView: (task: any) => ({ ...task, execution: { currentRunId: null, activeRunIds: [], reportIsCurrent: false } }),
  getTaskExecutionViews: (tasks: any[]) => tasks,
}))

import { runProjectTasksTool } from "../tools"

const entry = (overrides: Partial<SubagentCatalogEntry> & Pick<SubagentCatalogEntry, "id">): SubagentCatalogEntry => ({
  label: overrides.id, codingSubagentSupported: true, configured: true, available: true, detail: null, modelSource: "runtime",
  models: [], supportsProviderDefault: true, defaultModelId: null, allowsCustomModel: false, stale: false, state: "available", ...overrides,
})
const policy = (patch: Partial<EffectiveRoutingPolicy> = {}): EffectiveRoutingPolicy => {
  const { version: _v, ...base } = emptyRoutingPolicy()
  return { ...base, revisionKey: "1:0", ...patch }
}
const context = { chatId: "project-chat", subChatId: "main" }
const call = (input: Record<string, unknown>) => runProjectTasksTool(input, context) as Promise<any>
const create = (input: Record<string, unknown> = {}) => call({ action: "create", title: "T1", objective: "Do it", ...input })
const task = (overrides: Record<string, unknown> = {}) => ({
  id: "t1", orchestratorChatId: "project-chat", idempotencyKey: "t1", title: "T1", status: "done", provider: "claude-code", model: "opus", effort: "high",
  mode: "agent", scopePaths: [], report: null, lastError: null, taskChatId: "task-chat", taskSubChatId: "task-sub", ...overrides,
})

beforeEach(() => {
  state.created = []; state.retried = []; state.reassigned = []; state.sent = []; state.tasks = []
  state.policy = policy()
  state.orchestratorEngine = { provider: "kimi", model: null }
  state.catalog = {
    providers: [
      entry({ id: "claude-code", label: "Claude Code", kind: "subscription", models: ["opus", "sonnet"].map(id => ({ id, name: id, efforts: ["low", "medium", "high", "xhigh", "max"] })) }),
      entry({ id: "codex", label: "Codex", kind: "subscription", models: ["low", "medium", "high"].map(effort => ({ id: `gpt-6[${effort}]`, name: "GPT-6" })), defaultModelId: "gpt-6[medium]" }),
      entry({ id: "kimi", label: "Kimi", kind: "subscription", modelSource: "configured", allowsCustomModel: true, models: [{ id: "kimi-code/k3", name: "K3", efforts: ["low", "high"] }], ownDefaultModelId: "kimi-code/k3" }),
    ],
  }
})

describe("project_tasks create under the routing policy", () => {
  it("with no policy nothing changes: the main chat's own engine takes an unnamed task", async () => {
    await create()
    expect(state.created[0]).toMatchObject({ provider: "kimi" })
  })

  it("refuses a named engine the policy forbids, lists the allowed ones, and creates nothing", async () => {
    state.policy = policy({ forbid: [{ provider: "claude-code", model: "opus" }] })
    const result = await create({ provider: "claude-code", model: "opus" })
    expect(result.ok).toBe(false)
    expect(JSON.stringify(result)).toMatch(/Refused by the owner's routing policy.*forbidden list.*Allowed now/)
    expect(state.created).toHaveLength(0)
  })

  it("an unnamed task skips the forbidden default and goes to the next allowed engine, saying so", async () => {
    state.policy = policy({ forbid: [{ provider: "kimi" }] })
    const result = await create()
    expect(result.ok).toBe(true)
    expect(state.created[0].provider).not.toBe("kimi")
    expect(JSON.stringify(result)).toMatch(/Routing chose/)
  })

  it("the owner's priority for a kind of work picks the engine", async () => {
    state.policy = policy({ priorities: [{ taskKind: "review", prefer: [{ provider: "codex" }] }] })
    await create({ taskKind: "review" })
    expect(state.created[0]).toMatchObject({ provider: "codex" })
  })

  it("lowers the effort of an unnamed-engine task to the ceiling too", async () => {
    state.policy = policy({ ceiling: { maxEffort: "high" } })
    state.orchestratorEngine = { provider: "claude-code", model: "sonnet" }
    const result = await create({ taskKind: "implement", effort: "max" })
    expect(state.created[0]).toMatchObject({ provider: "claude-code", effort: "high" })
    expect(result.notes.join(" ")).toMatch(/lowered to "high"/)
  })

  it("lowers an effort deeper than the ceiling and says so", async () => {
    state.policy = policy({ ceiling: { maxEffort: "high" } })
    const result = await create({ provider: "claude-code", model: "sonnet", effort: "max" })
    expect(state.created[0]).toMatchObject({ provider: "claude-code", effort: "high" })
    expect(result.notes.join(" ")).toMatch(/lowered to "high"/)
  })

  it("the tier ceiling keeps an unnamed task off the strongest models", async () => {
    state.orchestratorEngine = { provider: "claude-code", model: "opus" }
    state.policy = policy({ ceiling: { maxTier: "standard" } })
    await create()
    expect(state.created[0]).toMatchObject({ provider: "claude-code", model: "sonnet" })
  })
})

describe("retry and follow-ups under the routing policy", () => {
  it("retry keeps the task's engine while the policy allows it", async () => {
    state.tasks = [task({ status: "failed" })]
    state.policy = policy({ forbid: [{ provider: "codex" }] })
    await call({ action: "retry", taskId: "t1" })
    expect(state.retried[0].engine).toBeUndefined()
  })

  it("retry moves a task whose engine is now forbidden to the next allowed one", async () => {
    state.tasks = [task({ status: "failed" })]
    state.policy = policy({ forbid: [{ provider: "claude-code" }] })
    const result = await call({ action: "retry", taskId: "t1" })
    expect(result.ok).toBe(true)
    expect(state.retried[0].engine.provider).not.toBe("claude-code")
    expect(JSON.stringify(result)).toMatch(/Routing chose/)
  })

  it("retry names a forbidden engine: refused", async () => {
    state.tasks = [task({ status: "failed" })]
    state.policy = policy({ forbid: [{ provider: "codex" }] })
    expect(await call({ action: "retry", taskId: "t1", provider: "codex" })).toMatchObject({ ok: false, error: expect.stringMatching(/forbidden list/) })
    expect(state.retried).toHaveLength(0)
  })

  it("retry may run a finished task again", async () => {
    state.tasks = [task()]
    await call({ action: "retry", taskId: "t1", provider: "codex" })
    expect(state.retried[0].options).toMatchObject({ reopenDone: true })
  })

  it("send with provider and model moves a done task to that engine, then delivers the message", async () => {
    state.tasks = [task()]
    const result = await call({ action: "send", taskId: "t1", message: "now review it", provider: "codex", model: "gpt-6[high]" })
    expect(result.ok).toBe(true)
    expect(state.reassigned[0]).toMatchObject({ taskId: "t1", engine: { provider: "codex", model: "gpt-6[high]" } })
    expect(state.sent[0]).toMatchObject({ message: "now review it" })
  })

  it("send names an engine the policy forbids: refused, nothing sent", async () => {
    state.tasks = [task()]
    state.policy = policy({ forbid: [{ provider: "codex" }] })
    expect(await call({ action: "send", taskId: "t1", message: "x", provider: "codex" })).toMatchObject({ ok: false })
    expect(state.sent).toHaveLength(0)
    expect(state.reassigned).toHaveLength(0)
  })

  it("send names an unknown model: refused with the valid ones, never swapped", async () => {
    state.tasks = [task()]
    const result = await call({ action: "send", taskId: "t1", message: "x", provider: "codex", model: "gpt-9" })
    expect(result.ok).toBe(false)
    expect(state.reassigned).toHaveLength(0)
  })
})
