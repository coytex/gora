import { beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  tasks: [] as any[], rows: [] as any[], listeners: new Set<(event: any) => void>(),
  emitter: null as any,
}))
vi.mock("../../db", () => {
  const projects = { id: "project-id" }, chats = { id: "chat-id", kind: "kind", archivedAt: "archived", projectId: "project-id", updatedAt: "updated" }
  const projectTasks = { projectId: "project-id", taskChatId: "chat-id", status: "status", provider: "provider", title: "title", id: "task-id" }
  const getDatabase = () => ({ select: () => ({ from: (table: any) => {
    const result = { all: () => table === projects ? [{ id: "project", name: "orders", path: "/orders" }] : table === chats ? [{ id: "project-chat", projectId: "project" }] : state.tasks, where: () => result }
    return result
  } }) })
  return { projects, chats, projectTasks, getDatabase, getSqlite: vi.fn() }
})
vi.mock("../../git/git-factory", () => ({ hasUncommittedChanges: vi.fn() }))
vi.mock("../../project-visibility", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../project-visibility")>()), internalServiceProjectIds: () => new Set() }))
vi.mock("../../../runtime", () => ({ getRuntime: () => ({ events: { subscribe: (fn: any) => { state.listeners.add(fn); return () => state.listeners.delete(fn) } } }) }))
vi.mock("../index", async () => {
  const { EventEmitter } = await import("node:events")
  state.emitter = new EventEmitter()
  return {
    CHAT_KIND_PROJECT: "project", ensureProjectChat: vi.fn(), getProjectToolRole: vi.fn(), listLegacyWorkspaces: vi.fn(), setOrchestratorEngine: vi.fn(),
    getTaskByChat: (id: string) => state.tasks.find(t => t.taskChatId === id) ?? null,
    listTasks: () => state.tasks,
    toTaskView: (row: any) => row,
    projectOrchestratorEvents: state.emitter,
    projectTaskRunner: {},
  }
})
vi.mock("../execution-view", () => ({
  getTaskExecutionView: (task: any) => state.rows.find(t => t.id === task.id) ?? task,
  getTaskExecutionViews: (tasks: any[]) => tasks.map(task => state.rows.find(t => t.id === task.id) ?? task),
  findTaskForRun: (id: string) => id === "current-run" || id === "child" ? { id: "task", projectId: "project", orchestratorChatId: "project-chat" } : null,
}))

import { projectOrchestratorRouter } from "../../trpc/routers/project-orchestrator"

const caller = () => projectOrchestratorRouter.createCaller({ identity: { kind: "internal", source: "execution-regression" }, getWindow: () => null })
beforeEach(() => {
  state.tasks = [{ id: "task", projectId: "project", orchestratorChatId: "project-chat", taskChatId: "task-chat", taskSubChatId: "sub", title: "Task", status: "done", provider: "codex", model: "old", report: { status: "completed", summary: "Yesterday" } }]
  state.rows = [{ ...state.tasks[0], status: "running", provider: "claude-code", model: "opus", report: null, execution: { activeRunIds: ["current-run", "child"] } }]
  state.listeners.clear()
})

describe("project API and event views", () => {
  it("sidebar overview sees actual execution rather than yesterday's stored status", async () => {
    const projects = await caller().overview()
    expect(projects[0].tasks[0]).toMatchObject({ status: "running", provider: "claude-code" })
  })
  it("project task panel and task strip agree with the overview", async () => {
    const api = caller()
    expect((await api.tasks({ chatId: "project-chat" }))[0]).toMatchObject({ status: "running", report: null })
    expect(await api.taskForChat({ chatId: "task-chat" })).toMatchObject({ status: "running", report: null })
    expect(await api.taskForChat({ chatId: "missing" })).toBeNull()
  })
  it("refreshes existing clients on a child status transition and unsubscribes cleanly", async () => {
    const received: any[] = []
    const observable = await caller().onEvent()
    const subscription = observable.subscribe({ next: event => received.push(event) })
    for (const fn of state.listeners) fn({ channel: "runs:changed", payload: { runId: "child", status: "completed" } })
    expect(received).toContainEqual({ type: "tasks-changed", taskId: "task", projectId: "project", orchestratorChatId: "project-chat" })
    subscription.unsubscribe()
    expect(state.listeners.size).toBe(0)
  })
  it("ignores unrelated runtime events and unknown run identities", async () => {
    const received: any[] = []
    const observable = await caller().onEvent()
    const subscription = observable.subscribe({ next: event => received.push(event) })
    for (const fn of state.listeners) {
      fn({ channel: "other", payload: { runId: "child" } })
      fn({ channel: "runs:changed", payload: { runId: "foreign" } })
    }
    expect(received).toEqual([])
    subscription.unsubscribe()
  })
  it("tasksSummary is the light list: no brief, no scope, the report cut to its summary", async () => {
    state.rows = [{ ...state.tasks[0], status: "done", brief: { goal: "x".repeat(10_000) }, scopePaths: ["a"], report: { status: "completed", summary: "Done", details: "d".repeat(50_000) }, execution: { activeRunIds: [] }, attention: null, dismissed: false }]
    const rows = await caller().tasksSummary({ chatId: "project-chat" })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: "task", status: "done", report: { summary: "Done" } })
    expect(rows[0]).not.toHaveProperty("brief")
    expect(JSON.stringify(rows).length).toBeLessThan(1_500)
  })
  it("taskForChats answers many chats in one call, null for a chat without a task", async () => {
    const answer = await caller().taskForChats({ chatIds: ["task-chat", "missing", "task-chat"] })
    expect(Object.keys(answer).sort()).toEqual(["missing", "task-chat"])
    expect(answer["task-chat"]).toMatchObject({ status: "running" })
    expect(answer.missing).toBeNull()
  })
  it("tells the clients a run of a chat changed, a subagent or a chat turn too", async () => {
    const received: any[] = []
    const subscription = (await caller().onEvent()).subscribe({ next: event => received.push(event) })
    for (const fn of state.listeners) fn({ channel: "runs:changed", payload: { runId: "foreign", chatId: "chat-9", status: "running" } })
    expect(received).toEqual([{ type: "runs-changed", chatId: "chat-9" }])
    subscription.unsubscribe()
  })
})
