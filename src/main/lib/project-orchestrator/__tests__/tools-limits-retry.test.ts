import { beforeEach, describe, expect, it, vi } from "vitest"
import type { SubagentCatalog, SubagentCatalogEntry } from "../../../../shared/subagent-selection"

/**
 * project_tasks when a provider is at its usage limit: the list says so, a
 * create on it starts nothing and names the alternatives, and action=retry
 * runs the failed task again on another engine instead of a duplicate.
 */
const state = vi.hoisted(() => ({
  created: [] as any[],
  retried: [] as any[],
  tasks: [] as any[],
  catalog: null as any,
  configured: null as any,
  agentCancelled: new Set<string>(),
}))
vi.mock("../../db", () => ({ chats: {}, projects: {}, subChats: {}, getDatabase: () => ({}) }))
vi.mock("ai", () => ({ tool: (definition: any) => definition }))
vi.mock("../git", () => ({ applyIntegration: vi.fn(), previewIntegration: vi.fn() }))
vi.mock("../../runs/registry", () => ({ getRunRegistry: () => ({ activeForSubChat: () => null }) }))
vi.mock("../../models/config", () => ({ resolvePurpose: vi.fn(async () => state.configured) }))
vi.mock("../../subagents/catalog", () => ({
  getSubagentCatalog: vi.fn(async (input?: { provider?: string }) => {
    const catalog = state.catalog as SubagentCatalog
    return input?.provider ? { providers: catalog.providers.filter(entry => entry.id === input.provider) } : catalog
  }),
}))
vi.mock("../repository", () => ({
  createProjectTask: vi.fn(async (input: any) => {
    const existing = state.tasks.find(task => task.idempotencyKey === input.idempotencyKey)
    if (existing) return { created: false, scopeWarnings: [], task: existing }
    state.created.push(input)
    return { created: true, scopeWarnings: [], task: { id: "new", orchestratorChatId: "project-chat", title: input.title, status: "queued", provider: input.provider, model: input.model ?? null, effort: input.effort ?? null, mode: "agent", scopePaths: [], report: null, lastError: null, taskChatId: "task-chat" } }
  }),
  getOrchestratorSubChat: () => ({ provider: "kimi", model: null }),
  getProjectChat: (id: string) => id === "project-chat" ? { id: "project-chat", projectId: "project" } : null,
  getSubChatEngine: (task: any) => ({ provider: task.provider, model: task.model ?? null }),
  getTask: (id: string) => state.tasks.find(task => task.id === id) ?? null,
  getTaskByChat: vi.fn(),
  getTaskByIdempotencyKey: (_chatId: string, key: string) => state.tasks.find(task => task.idempotencyKey === key) ?? null,
  listTasks: () => state.tasks,
  updateTask: vi.fn(),
}))
vi.mock("../attention-marks", () => ({
  isTaskCancelledByAgent: (id: string) => state.agentCancelled.has(id),
  markTaskCancelledByAgent: (id: string) => { state.agentCancelled.add(id) },
}))
vi.mock("../runner", () => ({
  projectTaskRunner: {
    enqueue: vi.fn(),
    whenIdle: vi.fn(async () => {}),
    queueInfo: vi.fn(async () => null),
    slotsFor: vi.fn(async () => ({ project: { running: 0, queued: 0, limit: 8, free: 8 }, engines: [] })),
    validateModel: vi.fn(async (_provider: string, model: string | null) => ({ status: "unchecked", model, reason: "offline" })),
    retryTask: vi.fn(async (taskId: string, engine?: any) => {
      state.retried.push({ taskId, engine })
      const task = state.tasks.find(item => item.id === taskId)
      return { ...task, ...(engine ?? {}), status: "queued", lastError: null }
    }),
  },
}))
vi.mock("../execution-view", () => ({
  getTaskExecutionView: (task: any) => ({ ...task, execution: { currentRunId: null, activeRunIds: [], reportIsCurrent: false } }),
  getTaskExecutionViews: (tasks: any[]) => tasks,
}))

import { runProjectTasksTool } from "../tools"
import { projectTaskRunner } from "../runner"

function entry(overrides: Partial<SubagentCatalogEntry> & Pick<SubagentCatalogEntry, "id">): SubagentCatalogEntry {
  return {
    label: overrides.id, codingSubagentSupported: true, configured: true, available: true, detail: null,
    modelSource: "runtime", models: [], supportsProviderDefault: true, defaultModelId: null,
    allowsCustomModel: false, stale: false, ...overrides,
  }
}

const WEEK_RESET = Date.UTC(2026, 10, 10, 17, 0)
const LIMIT = { until: WEEK_RESET, text: "limited until 10 Nov, 20:00 (Europe/Moscow): usage limit reached" }
const LIMIT_ERROR = "You've hit your weekly limit · resets Nov 10, 5pm (UTC)"
const context = { chatId: "project-chat", subChatId: "main" }
const call = (input: Record<string, unknown>) => runProjectTasksTool(input, context) as Promise<any>
const create = (input: Record<string, unknown>) => call({ action: "create", title: "T11 crawler", objective: "Crawl the source", ...input })

function task(overrides: Record<string, unknown> = {}) {
  return {
    id: "t11", orchestratorChatId: "project-chat", idempotencyKey: "t11", title: "T11 crawler", status: "failed",
    provider: "claude-code", model: "sonnet", effort: "high", mode: "agent", scopePaths: [], report: null,
    lastError: LIMIT_ERROR, taskChatId: "task-chat", taskSubChatId: "task-sub", ...overrides,
  }
}

beforeEach(() => {
  state.created = []
  state.retried = []
  state.tasks = []
  state.configured = null
  state.agentCancelled.clear()
  state.catalog = {
    providers: [
      entry({ id: "claude-code", label: "Claude Code", kind: "subscription", limited: LIMIT, models: ["opus", "sonnet"].map(id => ({ id, name: id, efforts: ["low", "medium", "high", "xhigh", "max"] })) }),
      entry({ id: "codex", label: "Codex", kind: "subscription",
        models: ["low", "medium", "high"].map(effort => ({ id: `gpt-6-luna[${effort}]`, name: "GPT-6 Luna" })), defaultModelId: "gpt-6-luna[medium]" }),
      entry({ id: "kimi", label: "Kimi", kind: "subscription", modelSource: "configured", allowsCustomModel: true,
        models: [{ id: "kimi-code/k3", name: "K3", efforts: ["low", "high"] }], ownDefaultModelId: "kimi-code/k3" }),
      entry({ id: "cursor", label: "Cursor", available: false, detail: "Not signed in.", modelSource: "unavailable" }),
    ],
  }
})

describe("project_tasks with a provider at its usage limit", () => {
  it("action=providers shows it as limited until the reset, after the usable providers", async () => {
    const result = await call({ action: "providers" })
    expect(result.providers.map((p: any) => p.id)).toEqual(["codex", "kimi", "claude-code", "cursor"])
    expect(result.providers[2]).toMatchObject({ id: "claude-code", limited: LIMIT.text })
    expect(result.providers[0].limited).toBeUndefined()
  })

  it("create on it starts nothing and names the limit and the alternatives", async () => {
    const result = await create({ provider: "claude-code", model: "sonnet" })
    expect(result.ok).toBe(false)
    expect(result.error).toContain("Claude Code (claude-code) is limited until 10 Nov, 20:00 (Europe/Moscow): usage limit reached")
    expect(result.error).toContain("Available now: codex, kimi.")
    expect(result.limited).toEqual({ provider: "claude-code", until: new Date(WEEK_RESET).toISOString() })
    expect(state.created).toEqual([])
  })

  it("moves the owner's default for new tasks to the next usable engine when that provider is limited, and says so", async () => {
    state.configured = { provider: "claude-code", modelId: "opus" }
    const result = await create({})
    // This chat's own engine (kimi) is the first fallback; the model of the limited default is not carried over.
    expect(result).toMatchObject({ ok: true, status: "created" })
    expect(state.created[0]).toMatchObject({ provider: "kimi" })
    expect(state.created[0].model ?? null).not.toBe("opus")
    expect(JSON.stringify(result.notes)).toMatch(/Claude Code \(claude-code\) is limited until.*replaced by Kimi/)
    state.created.length = 0
    // Once the limit lifts, the same call creates the task.
    state.catalog.providers[0] = { ...state.catalog.providers[0], limited: undefined }
    expect(await create({})).toMatchObject({ ok: true, status: "created" })
    expect(state.created[0]).toMatchObject({ provider: "claude-code", model: "opus" })
  })

  it("an unknown provider is answered with the providers that can run now", async () => {
    const result = await create({ provider: "gemini" })
    expect(result.error).toContain("Valid providers: codex, kimi.")
  })
})

describe("project_tasks when a provider only reads as used up (a window reading, no run failed)", () => {
  const advisory = () => { state.catalog.providers[0] = { ...state.catalog.providers[0], limited: { ...LIMIT, advisory: true } } }

  it("create and retry on it still start, with a note that it may fail on the limit", async () => {
    advisory()
    const created = await create({ provider: "claude-code", model: "sonnet" })
    expect(created).toMatchObject({ ok: true, status: "created" })
    expect(JSON.stringify(created.notes)).toContain("no run has failed on it")
    expect(state.created).toHaveLength(1)

    state.tasks = [task()]
    const retried = await call({ action: "retry", taskId: "t11" })
    expect(retried).toMatchObject({ ok: true, status: "retrying" })
    expect(JSON.stringify(retried.notes)).toContain("no run has failed on it")
  })

  it("is still listed after the usable providers, and is not called refused", async () => {
    advisory()
    const result = await call({ action: "providers" })
    expect(result.providers.find((p: any) => p.id === "claude-code")).toMatchObject({ limited: LIMIT.text, limitedAdvisory: true })
  })
})

describe("project_tasks: the same idempotencyKey as a failed or cancelled task", () => {
  it("returns the existing task with how to run it again, whatever engine was asked for", async () => {
    state.tasks = [task()]
    for (const provider of ["claude-code", "kimi"]) {
      const result = await create({ provider, idempotencyKey: "t11" })
      expect(result).toMatchObject({ ok: true, status: "existing", task: { id: "t11", status: "failed" }, engine: "claude-code/sonnet · effort high" })
      expect(result.note).toContain('action=retry {taskId: "t11"')
      expect(result.note).toContain("nothing was started")
    }
    expect(state.created).toEqual([])
    state.tasks = [task({ status: "cancelled" })]
    expect((await create({ provider: "kimi", idempotencyKey: "t11" })).note).toContain("which is cancelled")
  })

  it("does not point a running or finished task at retry", async () => {
    state.tasks = [task({ status: "running", lastError: null })]
    const result = await create({ provider: "kimi", idempotencyKey: "t11" })
    expect(result).toMatchObject({ ok: true, status: "existing" })
    expect(result.note).not.toContain("action=retry")
  })
})

describe("project_tasks action=retry", () => {
  it("runs the failed task again on another provider, with the model and effort checked there", async () => {
    state.tasks = [task()]
    const result = await call({ action: "retry", taskId: "t11", provider: "kimi", effort: "high" })
    expect(result).toMatchObject({ ok: true, status: "retrying", task: { id: "t11" }, engine: "kimi/default model · effort high" })
    expect(state.retried).toEqual([{ taskId: "t11", engine: { provider: "kimi", model: null, effort: "high" } }])
    expect(state.created).toEqual([])
  })

  it("does not restart a task the owner cancelled until the owner has agreed; one the agent cancelled itself it may", async () => {
    state.tasks = [task({ status: "cancelled", lastError: null })]
    const refused = await call({ action: "retry", taskId: "t11", provider: "codex" })
    expect(refused.ok).toBe(false)
    expect(refused.error).toContain("Ask the owner")
    expect(state.retried).toEqual([])
    expect(await call({ action: "retry", taskId: "t11", provider: "codex", ownerApproved: true })).toMatchObject({ ok: true, status: "retrying" })
    state.retried = []
    state.agentCancelled.add("t11")
    expect(await call({ action: "retry", taskId: "t11", provider: "codex" })).toMatchObject({ ok: true, status: "retrying" })
  })

  it("reopens a cancelled task as the same task", async () => {
    state.tasks = [task({ status: "cancelled", lastError: null })]
    expect(await call({ action: "retry", taskId: "t11", provider: "codex", ownerApproved: true })).toMatchObject({ ok: true, status: "retrying", task: { id: "t11" } })
    expect(vi.mocked(projectTaskRunner.retryTask).mock.calls.at(-1)).toEqual(["t11", { provider: "codex", model: null, effort: null }, { reopenCancelled: true, reopenDone: true }])
  })

  it("drops the old provider's model and level when only the provider changes", async () => {
    state.tasks = [task()]
    await call({ action: "retry", taskId: "t11", provider: "codex" })
    expect(state.retried[0]).toEqual({ taskId: "t11", engine: { provider: "codex", model: null, effort: null } })
    await call({ action: "retry", taskId: "t11", provider: "codex", model: "gpt-6-luna", effort: "high" })
    expect(state.retried[1].engine).toEqual({ provider: "codex", model: "gpt-6-luna[high]", effort: "high" })
  })

  it("refuses the task's own provider while it is limited, and an engine the new provider does not have", async () => {
    state.tasks = [task()]
    const same = await call({ action: "retry", taskId: "t11" })
    expect(same.ok).toBe(false)
    expect(same.error).toContain("limited until 10 Nov, 20:00 (Europe/Moscow)")
    expect(same.error).toContain("Available now: codex, kimi.")
    const model = await call({ action: "retry", taskId: "t11", provider: "codex", model: "gpt-9" })
    expect(model.error).toContain('Unknown model "gpt-9" for codex')
    const effort = await call({ action: "retry", taskId: "t11", provider: "kimi", effort: "max" })
    expect(effort.error).toContain('Effort "max" is not offered')
    expect(state.retried).toEqual([])
  })

  it("retries on the task's own engine once nothing is named and the provider works", async () => {
    state.tasks = [task({ provider: "codex", model: "gpt-6-luna[high]", effort: "high", lastError: "Provider crashed" })]
    expect(await call({ action: "retry", taskId: "t11" })).toMatchObject({ ok: true, status: "retrying" })
    expect(state.retried).toEqual([{ taskId: "t11", engine: undefined }])
  })

  it("needs a task of this project", async () => {
    expect(await call({ action: "retry" })).toMatchObject({ ok: false, error: "retry needs taskId." })
    state.tasks = [task({ orchestratorChatId: "another-project" })]
    expect(await call({ action: "retry", taskId: "t11" })).toMatchObject({ ok: false, error: "Task not found." })
    expect(await call({ action: "retry", taskId: "t11", provider: "gemini" })).toMatchObject({ ok: false })
  })
})
