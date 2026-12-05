import { beforeEach, describe, expect, it, vi } from "vitest"
import type { SubagentCatalog, SubagentCatalogEntry } from "../../../../shared/subagent-selection"

/** project_tasks create with tasks[]: a whole plan in one call, with dependencies, atomic validation and idempotent resends. */
const state = vi.hoisted(() => ({
  created: [] as any[],
  tasks: [] as any[],
  enqueued: [] as string[],
  order: [] as string[],
  catalog: null as any,
  queued: new Set<string>(),
}))
vi.mock("../../db", () => ({ chats: {}, projects: {}, subChats: {}, getDatabase: () => ({}) }))
vi.mock("ai", () => ({ tool: (definition: any) => definition }))
vi.mock("../git", () => ({ applyIntegration: vi.fn(), previewIntegration: vi.fn() }))
vi.mock("../../runs/registry", () => ({ getRunRegistry: () => ({ activeForSubChat: () => null }) }))
vi.mock("../../models/config", () => ({ resolvePurpose: vi.fn(async () => null) }))
vi.mock("../../subagents/catalog", () => ({
  getSubagentCatalog: vi.fn(async (input?: { provider?: string }) => {
    const catalog = state.catalog as SubagentCatalog
    return input?.provider ? { providers: catalog.providers.filter(entry => entry.id === input.provider) } : catalog
  }),
}))
vi.mock("../repository", () => ({
  createProjectTask: vi.fn(async (input: any) => {
    const existing = state.tasks.find(task => task.idempotencyKey === input.idempotencyKey)
    if (existing) return { created: false, scopeWarnings: [], implicitDependsOn: [], task: existing }
    state.created.push(input)
    state.order.push(input.idempotencyKey)
    const task = {
      id: `id-${input.idempotencyKey}`, orchestratorChatId: "project-chat", idempotencyKey: input.idempotencyKey, title: input.title,
      status: "queued", provider: input.provider, model: input.model ?? null, effort: input.effort ?? null, mode: input.mode ?? "agent",
      scopePaths: input.scopePaths ?? [], dependsOn: (input.dependsOn ?? []).map((taskId: string) => ({ taskId })), report: null, lastError: null, taskChatId: "task-chat",
    }
    state.tasks.push(task)
    const overlap = (input.scopePaths ?? []).includes("shared")
      ? [{ taskId: "id-earlier", title: "Earlier", paths: ["shared"] }] : []
    return { created: true, scopeWarnings: overlap, implicitDependsOn: overlap, task }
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
vi.mock("../task-branch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../task-branch")>()
  return { ...actual, taskBranchProblem: async (_project: string, name: string) => name === "feat/taken" ? 'A branch named "feat/taken" already exists' : actual.branchNameFormatProblem(name) }
})
vi.mock("../attention-marks", () => ({ isTaskCancelledByAgent: () => false, markTaskCancelledByAgent: vi.fn() }))
vi.mock("../runner", () => ({
  projectTaskRunner: {
    enqueue: vi.fn((id: string) => { state.enqueued.push(id) }),
    whenIdle: vi.fn(async () => {
      // The scheduler starts what is not waiting: tasks with prerequisites stay queued.
      for (const task of state.tasks) if (!task.dependsOn.length) task.status = "running"
    }),
    queueInfo: vi.fn(async (id: string) => {
      const task = state.tasks.find(item => item.id === id)
      if (!task || task.status !== "queued") return null
      const blockedBy = task.dependsOn.map((dependency: any) => ({ taskId: dependency.taskId, title: dependency.taskId, status: "queued", implicit: false }))
      return { position: blockedBy.length ? null : 1, reason: blockedBy.length ? "waiting for prerequisites" : "the project runs 8 of 8 tasks at once", blockedBy, projectRunning: 0, projectLimit: 8, engine: null }
    }),
    slotsFor: vi.fn(async () => ({
      project: { running: 2, queued: 1, limit: 8, free: 6 },
      engines: [{ provider: "kimi", running: 2, cap: 8, free: 6 }, { provider: "acp:local-qwen38", running: 1, cap: 1, free: 0, note: "a local model serves one request at a time" }],
    })),
    sendToTask: vi.fn(async (id: string) => ({ ...state.tasks.find(item => item.id === id), delivery: { mode: "stored_until_start", queued: true, note: "stored" } })),
    updateWaitingTask: vi.fn(async (id: string, change: any) => ({ ok: true, task: state.tasks.find(item => item.id === id), changes: [JSON.stringify(change)] })),
    validateModel: vi.fn(async (_provider: string, model: string | null) => ({ status: "unchecked", model, reason: "offline" })),
  },
}))
vi.mock("../execution-view", () => ({
  getTaskExecutionView: (task: any) => ({ ...task, execution: { currentRunId: null, activeRunIds: [], reportIsCurrent: false } }),
  getTaskExecutionViews: (tasks: any[]) => tasks.map(task => ({ ...task, execution: { currentRunId: null, activeRunIds: [], reportIsCurrent: false } })),
}))

import { projectTasksToolShape, runProjectTasksTool } from "../tools"

function entry(overrides: Partial<SubagentCatalogEntry> & Pick<SubagentCatalogEntry, "id">): SubagentCatalogEntry {
  return {
    label: overrides.id, codingSubagentSupported: true, configured: true, available: true, detail: null,
    modelSource: "runtime", models: [], supportsProviderDefault: true, defaultModelId: null,
    allowsCustomModel: false, stale: false, ...overrides,
  }
}

const context = { chatId: "project-chat", subChatId: "main" }
const call = (input: Record<string, unknown>) => runProjectTasksTool(input, context) as Promise<any>
const spec = (key: string, extra: Record<string, unknown> = {}) => ({ title: `Task ${key}`, objective: `Do ${key}`, idempotencyKey: key, provider: "kimi", ...extra })

beforeEach(() => {
  state.created = []
  state.tasks = []
  state.enqueued = []
  state.order = []
  state.queued.clear()
  state.catalog = {
    providers: [
      entry({ id: "kimi", label: "Kimi", kind: "subscription", modelSource: "configured", allowsCustomModel: true, models: [{ id: "kimi-code/k3", name: "K3" }] }),
      entry({ id: "acp:local-qwen38", label: "qwen38", kind: "local", modelSource: "configured", models: [{ id: "qwen3.6-27b", name: "qwen3.6-27b" }], defaultModelId: "qwen3.6-27b" }),
    ],
  }
})

describe("project_tasks create with tasks[]", () => {
  it("accepts a whole plan in one call and creates prerequisites first, with their ids as dependsOn", async () => {
    const result = await call({
      action: "create",
      tasks: [
        spec("integration", { dependsOn: ["api", "ui"] }),
        spec("api", { scopePaths: ["src/api"] }),
        spec("ui", { scopePaths: ["src/ui"], dependsOn: ["api"] }),
        spec("docs", { mode: "plan" }),
      ],
    })
    expect(result.ok).toBe(true)
    expect(state.order).toEqual(["api", "ui", "integration", "docs"])
    expect(state.created.find(input => input.idempotencyKey === "ui").dependsOn).toEqual(["id-api"])
    expect(state.created.find(input => input.idempotencyKey === "integration").dependsOn).toEqual(["id-api", "id-ui"])
    // Every task exists before the first is scheduled.
    expect(state.enqueued).toEqual(["id-api", "id-ui", "id-integration", "id-docs"])
    expect(result.summary).toBe("4 tasks: 2 started now, 2 queued.")
    const byKey = Object.fromEntries(result.tasks.map((task: any) => [task.key, task]))
    expect(byKey.api.queue).toEqual({ state: "running" })
    expect(byKey.docs.queue).toEqual({ state: "running" })
    expect(byKey.ui.queue).toMatchObject({ state: "waiting_for_tasks", why: "waiting for prerequisites", waitingFor: [{ taskId: "id-api" }] })
    expect(byKey.integration.task.dependsOn).toEqual([{ taskId: "id-api" }, { taskId: "id-ui" }])
    expect(result.note).toContain("start by themselves")
  })

  it("applies the call's context, constraints and files to every task of the plan (rt #4: the schema accepted them and dropped them)", async () => {
    const result = await call({
      action: "create",
      context: "Shared project state",
      constraints: ["No new dependencies"],
      inputFiles: ["README.md"],
      successCriteria: ["Tests pass"],
      tasks: [
        spec("own", { context: "Own context", constraints: ["Keep the API", "No new dependencies"], inputFiles: ["src/a.ts"] }),
        { title: "Task bare", objective: "Do bare", idempotencyKey: "bare" },
      ],
    })
    expect(result.ok).toBe(true)
    const own = state.created.find(input => input.idempotencyKey === "own").brief
    const bare = state.created.find(input => input.idempotencyKey === "bare").brief
    expect(own.context).toBe("Shared project state\n\nOwn context")
    expect(own.constraints).toEqual(["No new dependencies", "Keep the API"])
    expect(own.inputFiles).toEqual(["README.md", "src/a.ts"])
    expect(bare.context).toBe("Shared project state")
    expect(bare.constraints).toEqual(["No new dependencies"])
    expect(bare.successCriteria).toEqual(["Tests pass"])
  })

  it("a task with no engine of its own takes the call's provider and model; one that names its own keeps it", async () => {
    await call({
      action: "create", provider: "kimi", model: "kimi-code/k3",
      tasks: [{ title: "Task a", objective: "Do a", idempotencyKey: "a" }, spec("b", { provider: "acp:local-qwen38", model: "qwen3.6-27b" })],
    })
    expect(state.created.find(input => input.idempotencyKey === "a")).toMatchObject({ provider: "kimi", model: "kimi-code/k3" })
    expect(state.created.find(input => input.idempotencyKey === "b")).toMatchObject({ provider: "acp:local-qwen38", model: "qwen3.6-27b" })
  })

  it("list says why an engine takes fewer tasks than the project limit (rt #3)", async () => {
    const result = await call({ action: "list" })
    expect(result.engineCaps).toContainEqual({
      provider: "acp:local-qwen38", tasksRunning: 1, taskCap: 1, childrenRunning: 0, childCap: null, reason: "a local model serves one request at a time",
    })
  })

  it("reports a scope overlap per task and says the task was ordered after the other", async () => {
    const result = await call({ action: "create", tasks: [spec("one", { scopePaths: ["shared"] })] })
    expect(result.tasks[0].scopeOverlaps).toEqual([
      { taskId: "id-earlier", title: "Earlier", paths: ["shared"], resolution: "this task starts after it is done (shared files)" },
    ])
  })

  it("warns when shared scope paths turned the plan into a chain, and not for a plan that stays parallel", async () => {
    const chained = await call({ action: "create", tasks: [spec("c1", { scopePaths: ["shared"] }), spec("c2", { scopePaths: ["shared"] }), spec("c3", { scopePaths: ["shared"] })] })
    expect(chained.parallelismWarning).toContain("3 of 3 new tasks wait for another task only because their scopePaths overlap")
    expect(chained.parallelismWarning).toContain("narrow the scopePaths")
    const parallel = await call({ action: "create", tasks: [spec("p1", { scopePaths: ["a"] }), spec("p2", { scopePaths: ["b"] }), spec("p3", { scopePaths: ["c"] })] })
    expect(parallel.parallelismWarning).toBeUndefined()
    expect(parallel.note).toContain("A prerequisite that ends partial still unblocks its dependents")
  })

  it("creates nothing when one task of the plan is invalid, and says which", async () => {
    const result = await call({ action: "create", tasks: [spec("fine"), spec("broken", { provider: "claude-code" })] })
    expect(result.ok).toBe(false)
    expect(result.error).toContain("Nothing was created: 1 of 2 tasks are invalid")
    expect(result.problems).toEqual([expect.objectContaining({ key: "broken", error: expect.stringContaining("claude-code") })])
    expect(state.created).toEqual([])
    expect(state.enqueued).toEqual([])
  })

  it("refuses a dependency cycle, a self-dependency, an unknown dependency and duplicate keys, creating nothing", async () => {
    const cycle = await call({ action: "create", tasks: [spec("a", { dependsOn: ["b"] }), spec("b", { dependsOn: ["a"] })] })
    expect(cycle).toMatchObject({ ok: false, error: expect.stringContaining("cycle") })
    const self = await call({ action: "create", tasks: [spec("a", { dependsOn: ["a"] })] })
    expect(self.error).toContain("cannot wait for itself")
    const unknown = await call({ action: "create", tasks: [spec("a", { dependsOn: ["ghost"] })] })
    expect(unknown.error).toContain('dependsOn "ghost": no task in this call or in the project')
    const duplicate = await call({ action: "create", tasks: [spec("a"), spec("a")] })
    expect(duplicate.error).toContain('idempotencyKey "a"')
    expect(state.created).toEqual([])
  })

  it("makes a resent plan safe: existing keys are reported as existing and dependents attach to them", async () => {
    await call({ action: "create", tasks: [spec("base")] })
    state.enqueued = []
    const resent = await call({ action: "create", tasks: [spec("base"), spec("extra", { dependsOn: ["base"] })] })
    expect(resent.ok).toBe(true)
    expect(state.created.map(input => input.idempotencyKey)).toEqual(["base", "extra"])
    expect(state.created[1].dependsOn).toEqual(["id-base"])
    expect(state.enqueued).toEqual(["id-extra"])
    expect(resent.summary).toBe("2 tasks: 0 started now, 1 queued, 1 already existed.")
    expect(resent.tasks.find((task: any) => task.key === "base")).toMatchObject({ status: "existing" })
  })

  it("accepts dependsOn on a task created later by key or by id", async () => {
    await call({ action: "create", tasks: [spec("first")] })
    const byKey = await call({ action: "create", ...spec("second-by-key", { dependsOn: ["first"] }) })
    expect(byKey.ok).toBe(true)
    const byId = await call({ action: "create", ...spec("second-by-id", { dependsOn: ["id-first"] }) })
    expect(byId.ok).toBe(true)
    expect(state.created.map(input => input.dependsOn)).toEqual([[], ["id-first"], ["id-first"]])
  })

  it("keeps the one-task answer shape, adds the queue, and refuses tasks[] together with title", async () => {
    const single = await call({ action: "create", ...spec("solo", { dependsOn: undefined }) })
    expect(single).toMatchObject({ ok: true, status: "created", task: { id: "id-solo" }, queue: { state: "running" } })
    expect(single.note).toContain("runs in the background")
    const queued = await call({ action: "create", ...spec("late", { dependsOn: ["solo"] }) })
    expect(queued.queue).toMatchObject({ state: "waiting_for_tasks" })
    expect(queued.note).toContain("queued, not running yet")
    const both = await call({ action: "create", title: "x", objective: "y", tasks: [spec("z")] })
    expect(both.error).toContain("either tasks[]")
    const none = await call({ action: "create" })
    expect(none.error).toContain("title and objective, or tasks[]")
  })

  it("shows free slots per engine in action=providers, and the queue in action=list", async () => {
    const providers = await call({ action: "providers" })
    expect(providers.projectSlots).toMatchObject({ running: 2, limit: 8, free: 6 })
    expect(providers.providers.find((p: any) => p.id === "acp:local-qwen38").slots).toEqual({ running: 1, max: 1, free: 0, note: "a local model serves one request at a time" })
    expect(providers.providers.find((p: any) => p.id === "kimi").slots).toMatchObject({ free: 6 })
    expect(providers.howToChoose).toContain("a task beyond them is queued and starts by itself")
    await call({ action: "create", tasks: [spec("root"), spec("child", { dependsOn: ["root"] })] })
    const list = await call({ action: "list" })
    expect(list.queued).toBe(1)
    expect(list.projectSlots).toMatchObject({ limit: 8 })
    expect(list.tasks.find((task: any) => task.id === "id-child").queue).toMatchObject({ state: "waiting_for_tasks" })
    expect(list.tasks.find((task: any) => task.id === "id-root").queue).toBeUndefined()
  })

  it("describes batch create and dependsOn to the model", () => {
    expect(projectTasksToolShape.tasks.description).toMatch(/whole plan in ONE call/)
    expect(projectTasksToolShape.dependsOn.description).toMatch(/starts by itself when they are done/)
    expect(projectTasksToolShape.action.description).toMatch(/tasks\[\]/)
  })
})

describe("project_tasks create with branchName", () => {
  it("passes a chosen branch name per task, trimmed, and leaves the others generated", async () => {
    const result = await call({ action: "create", tasks: [spec("a", { branchName: " feat/design-contract " }), spec("b")] })
    expect(result.ok).toBe(true)
    expect(state.created.find(input => input.idempotencyKey === "a").branchName).toBe("feat/design-contract")
    expect("branchName" in state.created.find(input => input.idempotencyKey === "b")).toBe(false)
  })
  it("accepts it on a single create", async () => {
    await call({ action: "create", title: "One", objective: "Do", idempotencyKey: "one", provider: "kimi", branchName: "feat/one" })
    expect(state.created[0].branchName).toBe("feat/one")
  })
  it("refuses an existing or invalid name and the same name twice, creating nothing", async () => {
    const taken = await call({ action: "create", tasks: [spec("a", { branchName: "feat/taken" }), spec("b")] })
    expect(taken.ok).toBe(false)
    expect(JSON.stringify(taken)).toContain("already exists")
    const bad = await call({ action: "create", tasks: [spec("c", { branchName: "bad name" })] })
    expect(bad.ok).toBe(false)
    const twice = await call({ action: "create", tasks: [spec("d", { branchName: "feat/x" }), spec("e", { branchName: "feat/x" })] })
    expect(twice.ok).toBe(false)
    expect(twice.error).toContain("branchName")
    expect(state.created).toEqual([])
  })
})

describe("project_tasks control API", () => {
  it("list is compact, pages with limit/offset and keeps unfinished tasks on the first page", async () => {
    for (let i = 0; i < 12; i++) {
      state.tasks.push({
        id: `d${i}`, orchestratorChatId: "project-chat", title: `Done ${i} ${"x".repeat(300)}`, status: "done", provider: "kimi", model: null, mode: "agent",
        scopePaths: Array.from({ length: 50 }, (_, n) => `src/p${n}`), dependsOn: [], report: { summary: "y".repeat(5_000) }, lastError: null, taskChatId: `c${i}`,
      })
    }
    state.tasks.push({ id: "q1", orchestratorChatId: "project-chat", title: "Open", status: "queued", provider: "kimi", model: null, mode: "agent", scopePaths: [], dependsOn: [{ taskId: "d0" }], report: null, lastError: null, taskChatId: "cq" })
    const page = await call({ action: "list", limit: 5 })
    expect(page.tasks).toHaveLength(5)
    expect(page.tasks[0]).toMatchObject({ id: "q1", dependsOn: ["d0"] })
    expect(page).toMatchObject({ total: 13, shown: 5, nextOffset: 5, more: 8 })
    expect(JSON.stringify(page).length).toBeLessThan(6_000)
    const rest = await call({ action: "list", limit: 50, offset: 5 })
    expect(rest.tasks).toHaveLength(8)
    expect(rest.nextOffset).toBeUndefined()
    expect(JSON.stringify(await call({ action: "list", limit: 50 })).length).toBeLessThan(20_000)
  })

  it("create answers with clipped reports, not whole ones, for tasks that already exist", async () => {
    state.tasks.push({ id: "id-big", orchestratorChatId: "project-chat", idempotencyKey: "big", title: "Big", status: "done", provider: "kimi", model: null, mode: "agent", scopePaths: [], dependsOn: [], report: { status: "completed", summary: "z".repeat(50_000), filesChanged: Array(500).fill("f") }, lastError: null, taskChatId: "cb" })
    const result = await call({ action: "create", tasks: [spec("big")] })
    expect(JSON.stringify(result).length).toBeLessThan(5_000)
  })

  it("send accepts text as an alias of message, and a missing message names what was sent", async () => {
    state.tasks.push({ id: "w1", orchestratorChatId: "project-chat", title: "Waiting", status: "queued", provider: "kimi", model: null, mode: "agent", scopePaths: [], dependsOn: [{ taskId: "x" }], report: null, lastError: null, taskChatId: "cw" })
    const ok = await call({ action: "send", taskId: "w1", text: "hello" })
    expect(ok).toMatchObject({ ok: true, delivery: { mode: "stored_until_start", queued: true } })
    const bad = await call({ action: "send", taskId: "w1" })
    expect(bad).toMatchObject({ ok: false, error: expect.stringContaining("text is accepted too") })
  })

  it("update resolves keys to ids and passes the change to the runner", async () => {
    state.tasks.push({ id: "id-a", idempotencyKey: "a", orchestratorChatId: "project-chat", title: "A", status: "queued", provider: "kimi", model: null, mode: "agent", scopePaths: [], dependsOn: [], report: null, lastError: null, taskChatId: "ca" })
    state.tasks.push({ id: "id-b", idempotencyKey: "b", orchestratorChatId: "project-chat", title: "B", status: "queued", provider: "kimi", model: null, mode: "agent", scopePaths: [], dependsOn: [], report: null, lastError: null, taskChatId: "cb2" })
    const { projectTaskRunner } = await import("../runner")
    const result = await call({ action: "update", taskId: "id-b", addDependsOn: ["a"], notes: "wait for a" })
    expect(result).toMatchObject({ ok: true, status: "updated" })
    expect(projectTaskRunner.updateWaitingTask).toHaveBeenCalledWith("id-b", { addDependsOn: ["id-a"], notes: "wait for a" }, expect.anything())
    expect(await call({ action: "update", taskId: "id-b", addDependsOn: ["ghost"] })).toMatchObject({ ok: false, error: expect.stringContaining("ghost") })
  })
})
