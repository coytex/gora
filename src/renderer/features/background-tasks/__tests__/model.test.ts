import { describe, expect, it } from "vitest"
import type { BackgroundRun } from "../../../../main/lib/subagents/background-runs"
import { buildBackgroundTasks, elapsedMs, type BackgroundItem, type BackgroundTaskSource } from "../model"

const task = (id: string, status: string, patch: Partial<BackgroundTaskSource> = {}): BackgroundTaskSource => ({
  id, title: `Task ${id}`, status, provider: "codex", taskChatId: `chat-${id}`,
  createdAt: 1_000, updatedAt: 1_000, startedAt: 1_000, finishedAt: null, lastError: null, report: null, ...patch,
})

const run = (runId: string, chatId: string, status: BackgroundRun["status"], patch: Partial<BackgroundRun> = {}): BackgroundRun => ({
  runId, parentRunId: `turn-${chatId}`, chatId, provider: "claude-code", model: null, effort: null, agentName: "Explore", title: `Run ${runId}`,
  status, statusReason: null, startedAt: 2_000, finishedAt: null, currentTool: null, outputTail: null, ...patch,
})

const ids = (items: BackgroundItem[]) => items.map((item) => item.id)

describe("background tasks model", () => {
  // An orchestrator chat "main": three tasks plus its own subagent runs.
  const tasks = [
    task("a", "running"),
    task("q", "queued", { startedAt: null, createdAt: 8_000 }),
    task("b", "done", { finishedAt: 5_000, report: { summary: "Fixed the login" } }),
    task("c", "failed", { finishedAt: 6_000, lastError: "Model is not available" }),
  ]
  const runs = [
    run("r2", "chat-a", "running", { parentRunId: "r1", startedAt: 3_000 }),
    run("r1", "chat-a", "running", { currentTool: "Read" }),
    run("own", "main", "stopped", { statusReason: "stall-timeout", startedAt: 2_500, finishedAt: 7_000 }),
    run("live", "main", "stalled", { startedAt: 4_000 }),
  ]
  const model = buildBackgroundTasks({ chatId: "main", tasks, ownTask: null, runs, hiddenBeforeAt: null })

  it("sections by status and nests task → runs → child runs", () => {
    expect(ids(model.running)).toEqual(["task:q", "run:live", "task:a"])
    expect(ids(model.finished)).toEqual(["run:own", "task:c", "task:b"])

    const a = model.running[2]
    expect(a).toMatchObject({ stop: { kind: "task", taskId: "a" }, openChatId: "chat-a" })
    expect(ids(a.children)).toEqual(["run:r1"])
    expect(a.children[0]).toMatchObject({ currentTool: "Read", stop: { kind: "run", runId: "r1" } })
    expect(ids(a.children[0].children)).toEqual(["run:r2"])
    expect(model.finished[0]).toMatchObject({ status: "stopped", reason: "Остановлено: нет активности", stop: null })
    expect(model.finished[1]).toMatchObject({ status: "failed", output: "Model is not available" })

    // A task chat lists its own task on top and its runs beside it, not under it.
    const own = buildBackgroundTasks({ chatId: "chat-a", tasks: [], ownTask: tasks[0], runs: runs.slice(0, 2), hiddenBeforeAt: null })
    expect(ids(own.running)).toEqual(["task:a", "run:r1"])
    expect(own.running[0].children).toEqual([])
  })

  it("ticks elapsed time while running and freezes it once finished", () => {
    expect(elapsedMs(model.running[2], 10_000)).toBe(9_000)
    expect(elapsedMs(model.running[2], 12_000)).toBe(11_000)
    expect(elapsedMs(model.finished[2], 12_000)).toBe(4_000)
    expect(elapsedMs(model.running[0], 12_000)).toBeNull()
  })

  it("hides finished items up to hiddenBeforeAt, never running ones", () => {
    const cleared = buildBackgroundTasks({ chatId: "main", tasks, ownTask: null, runs, hiddenBeforeAt: 6_000 })
    expect(ids(cleared.running)).toEqual(["task:q", "run:live", "task:a"])
    expect(ids(cleared.finished)).toEqual(["run:own"])
  })
})

describe("queued tasks that wait for other tasks", () => {
  it("name the tasks they wait for, and say nothing special once those are done", () => {
    const tasks = [
      task("api", "running", { title: "API" }),
      task("db", "queued", { title: "Schema", startedAt: null }),
      task("ui", "queued", { title: "UI", startedAt: null, dependsOn: [{ taskId: "api" }, { taskId: "db", implicit: true }] }),
      task("docs", "queued", { title: "Docs", startedAt: null, dependsOn: [{ taskId: "gone" }] }),
      task("done-dep", "done", { title: "Earlier", finishedAt: 5_000 }),
      task("late", "queued", { title: "Late", startedAt: null, dependsOn: [{ taskId: "done-dep" }] }),
    ]
    const model = buildBackgroundTasks({ chatId: "main", tasks, ownTask: null, runs: [], hiddenBeforeAt: null })
    const reason = (id: string) => [...model.running, ...model.finished].find((item) => item.id === `task:${id}`)!.reason
    expect(reason("ui")).toBe("Ждёт: API, Schema")
    // A prerequisite that no longer exists or is done holds nothing back: the usual queued label.
    expect(reason("docs")).toBe(reason("db"))
    expect(reason("late")).toBe(reason("db"))
    expect(reason("api")).toBeNull()
  })
})

describe("queued tasks and implicit prerequisites that ended badly", () => {
  it("do not list a failed or cancelled shares-files prerequisite, the runner ignores it, but do list a required one that failed", () => {
    const tasks = [
      task("shared-failed", "failed", { title: "SharedFailed" }),
      task("shared-cancelled", "cancelled", { title: "SharedCancelled" }),
      task("needed-failed", "failed", { title: "NeededFailed" }),
      task("a", "queued", { title: "A", startedAt: null, dependsOn: [{ taskId: "shared-failed", implicit: true }, { taskId: "shared-cancelled", implicit: true }] }),
      task("b", "queued", { title: "B", startedAt: null, dependsOn: [{ taskId: "needed-failed" }, { taskId: "shared-failed", implicit: true }] }),
    ]
    const model = buildBackgroundTasks({ chatId: "main", tasks, ownTask: null, runs: [], hiddenBeforeAt: null })
    const reason = (id: string) => [...model.running, ...model.finished].find((item) => item.id === `task:${id}`)!.reason
    expect(reason("a")).not.toContain("Ждёт")
    expect(reason("b")).toBe("Ждёт: NeededFailed")
  })
})

describe("the engine of a run row", () => {
  it("carries the run's model and level; an older record without them stays provider-only", () => {
    const built = buildBackgroundTasks({
      chatId: "main", tasks: [], ownTask: null, hiddenBeforeAt: null,
      runs: [run("a", "main", "running", { model: "opus", effort: "high" }), run("b", "main", "running", { model: undefined, effort: undefined } as Partial<BackgroundRun>)],
    })
    const byId = Object.fromEntries(built.running.map((item) => [item.id, item]))
    expect(byId["run:a"]).toMatchObject({ model: "opus", effort: "high" })
    expect(byId["run:b"]).toMatchObject({ model: null, effort: null })
  })
})

