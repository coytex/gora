import { beforeEach, describe, expect, it, vi } from "vitest"

/** project_tasks send / cancel and the task's task_wait, with the runner stubbed out. */
const state = vi.hoisted(() => ({
  task: null as any,
  sends: [] as any[],
  cancels: [] as any[],
  waits: [] as any[],
  throwCancelled: false,
}))
vi.mock("../../db", () => ({ chats: {}, projects: {}, subChats: {}, getDatabase: () => ({}) }))
vi.mock("ai", () => ({ tool: (definition: any) => definition }))
vi.mock("../git", () => ({ applyIntegration: vi.fn(), previewIntegration: vi.fn() }))
vi.mock("../../runs/registry", () => ({ getRunRegistry: () => ({ activeForSubChat: () => null }) }))
vi.mock("../../models/config", () => ({ resolvePurpose: vi.fn(async () => null) }))
vi.mock("../../subagents/catalog", () => ({ getSubagentCatalog: vi.fn(async () => ({ providers: [] })) }))
vi.mock("../repository", () => ({
  getProjectChat: (id: string) => id === "project-chat" ? { id: "project-chat", projectId: "project" } : null,
  getTask: (id: string) => (state.task?.id === id ? state.task : null),
  getTaskByChat: (chatId: string) => (state.task?.taskChatId === chatId ? state.task : null),
  getOrchestratorSubChat: () => null,
  getSubChatEngine: () => ({ provider: "kimi", model: null }),
  getTaskByIdempotencyKey: () => null,
  createProjectTask: vi.fn(),
  listTasks: () => [],
  updateTask: vi.fn(),
}))
vi.mock("../attention-marks", () => ({
  isTaskCancelledByAgent: () => false,
  markTaskCancelledByAgent: vi.fn(),
  setTaskWaiting: (id: string, waiting: any) => { state.waits.push([id, waiting]) },
}))
vi.mock("../execution-view", () => ({
  getTaskExecutionView: (task: any) => ({ ...task, execution: { currentRunId: null, activeRunIds: [], reportIsCurrent: false } }),
  getTaskExecutionViews: (tasks: any[]) => tasks,
}))
vi.mock("../runner", () => {
  class TaskCancelledError extends Error {
    cancelledBy: string | null
    constructor(taskId: string, cancelledBy: string | null) {
      super(`The task was cancelled; use action=retry {taskId: "${taskId}"}`)
      this.name = "TaskCancelledError"
      this.cancelledBy = cancelledBy
    }
  }
  return {
    TaskCancelledError,
    requestWakeOnDone: vi.fn(),
    projectTaskRunner: {
      sendToTask: vi.fn(async (id: string, message: string, delivery: string) => {
        state.sends.push({ id, message, delivery })
        if (state.throwCancelled) throw new TaskCancelledError(id, "owner")
        return { ...state.task, status: "running", delivery: { mode: delivery, queued: delivery === "after_turn", note: "n" } }
      }),
      cancelTask: vi.fn(async (id: string, actor: string) => { state.cancels.push({ id, actor }); return { ...state.task, status: "cancelled" } }),
    },
  }
})

import { runProjectTasksTool, runTaskWaitTool } from "../tools"

const context = { chatId: "project-chat", subChatId: "main" }
const call = (input: Record<string, unknown>) => runProjectTasksTool(input, context) as Promise<any>

beforeEach(() => {
  state.task = { id: "t1", orchestratorChatId: "project-chat", taskChatId: "task-chat", title: "T", status: "running", provider: "kimi", model: null, mode: "agent", scopePaths: [], dependsOn: [], report: null, lastError: null }
  state.sends = []
  state.cancels = []
  state.waits = []
  state.throwCancelled = false
})

describe("project_tasks send", () => {
  it("does not interrupt by default (rt #6) and returns the task as it is after the message, with how it was delivered", async () => {
    const result = await call({ action: "send", taskId: "t1", message: "also add tests" })
    expect(state.sends).toEqual([{ id: "t1", message: "also add tests", delivery: "after_turn" }])
    expect(result).toMatchObject({ ok: true, task: { id: "t1", status: "running" }, delivery: { mode: "after_turn", queued: true } })
  })

  it("interrupts only when asked to", async () => {
    await call({ action: "send", taskId: "t1", message: "stop that", delivery: "interrupt" })
    expect(state.sends[0].delivery).toBe("interrupt")
  })

  it("a cancelled task is answered with how to run it again, not an opaque error", async () => {
    state.throwCancelled = true
    const result = await call({ action: "send", taskId: "t1", message: "hello" })
    expect(result.ok).toBe(false)
    expect(result.error).toContain("action=retry")
    expect(result.cancelledBy).toBe("owner")
  })
})

describe("project_tasks cancel", () => {
  it("records the main agent as the one who cancelled", async () => {
    await call({ action: "cancel", taskId: "t1" })
    expect(state.cancels).toEqual([{ id: "t1", actor: "main_agent" }])
  })
})

describe("task_wait", () => {
  it("declares the task waiting for a bounded time, so the stall check leaves it alone (rt #7)", () => {
    const before = Date.now()
    const result = runTaskWaitTool({ reason: "deploy lock held by another task", minutes: 20 }, { chatId: "task-chat" })
    expect(result.ok).toBe(true)
    const [id, waiting] = state.waits[0]
    expect(id).toBe("t1")
    expect(waiting.reason).toBe("deploy lock held by another task")
    expect(waiting.until).toBeGreaterThanOrEqual(before + 20 * 60_000)
    expect(waiting.until).toBeLessThan(before + 21 * 60_000)
  })

  it("is only for task chats", () => {
    expect(runTaskWaitTool({ reason: "x" }, { chatId: "some-other-chat" })).toMatchObject({ ok: false })
  })
})
