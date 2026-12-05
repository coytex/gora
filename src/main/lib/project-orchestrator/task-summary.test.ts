import { describe, expect, it } from "vitest"
import type { ExecutionTaskView } from "./execution-view"
import { selectTaskSummaries, toMobileTask, toOverviewTask, toSlimOverviewTask, toTaskSummary } from "./task-summary"

const task = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id, projectId: "p", orchestratorChatId: "o", taskChatId: `c-${id}`, taskSubChatId: null, title: id,
  brief: { goal: "x".repeat(5000) }, scopePaths: ["a"], dependsOn: [], provider: "claude-code", model: null, mode: "agent",
  status, report: null, lastError: null, revision: 1, createdAt: 1, updatedAt: 1, startedAt: null, finishedAt: null, lastActivityAt: null,
  execution: { currentRunId: null, activeRunIds: [], reportIsCurrent: false }, attention: null, dismissed: false, ...extra,
}) as unknown as ExecutionTaskView

describe("task summaries", () => {
  it("drop the brief, scope and previous report and cut a long report to its summary", () => {
    const row = toTaskSummary(task("t", "done", { report: { summary: "s".repeat(5000), details: "d".repeat(100_000) }, previousReport: { summary: "old" } }))
    expect(row).not.toHaveProperty("brief")
    expect(row).not.toHaveProperty("scopePaths")
    expect(row).not.toHaveProperty("previousReport")
    expect(row.report!.summary.length).toBeLessThan(2_100)
    expect(JSON.stringify(row).length).toBeLessThan(4_000)
  })

  it("keeps every unfinished task and only the newest finished ones", () => {
    const rows = [task("r", "running"), ...Array.from({ length: 30 }, (_, i) => task(`d${i}`, "done")), task("q", "queued")]
    const picked = selectTaskSummaries(rows, 20)
    expect(picked.map((t) => t.id)).toEqual(["r", ...Array.from({ length: 20 }, (_, i) => `d${i}`), "q"])
  })

  it("the mobile row keeps every task, a 500 character goal and no heavy field", () => {
    const row = toMobileTask(task("t", "done", { report: { summary: "s".repeat(5000), details: "d".repeat(100_000) }, previousReport: { summary: "old" }, scope: { paths: ["a"] } }))
    expect(row.brief).toEqual({ goal: `${"x".repeat(500)}…` })
    expect(row).not.toHaveProperty("scopePaths")
    expect(row).not.toHaveProperty("previousReport")
    expect(row.report!.summary.length).toBeLessThan(2_100)
    expect(JSON.stringify(row).length).toBeLessThan(5_000)
    expect(toMobileTask(task("n", "queued", { brief: null })).brief).toBeNull()
    expect(toMobileTask(task("s", "queued", { brief: { goal: "short" } })).brief).toEqual({ goal: "short" })
  })

  it("the slim overview row cuts execution and drops the steps of a finished task only", () => {
    const step = { tool: "Bash", label: "ls", at: 5 }
    const execution = { currentRunId: "r", activeRunIds: ["r"], reportIsCurrent: true, provider: "kimi", model: "m", resolvedModel: "m2", errorText: "e".repeat(2000) }
    const running = toSlimOverviewTask(task("r", "running", { execution, currentStep: step, lastStep: step }))
    const finished = toSlimOverviewTask(task("f", "done", { execution, currentStep: step, lastStep: step }))
    expect(running.currentStep).toEqual(step)
    expect(finished.currentStep).toBeNull()
    expect(finished.lastStep).toBeNull()
    expect(Object.keys(running.execution!).sort()).toEqual(["activeRunIds", "errorText", "lastActivityAt"])
    expect(running.execution!.errorText!.length).toBeLessThan(310)
    expect(running.execution!.activeRunIds).toEqual(["r"])
    expect(finished.id).toBe("f")
    const full = task("x", "done", { execution, currentStep: step, lastStep: step })
    expect(JSON.stringify(toSlimOverviewTask(full)).length).toBeLessThan(JSON.stringify(toOverviewTask(full)).length / 2)
  })
})

describe("the light task list shows a new task at once (incident 2026-12-05)", () => {
  it("keeps queued and running tasks however many finished ones are newer or older", () => {
    const tasks = [task("fresh-queued", "queued"), ...Array.from({ length: 30 }, (_, i) => task(`done-${i}`, "done")), task("old-running", "running")]
    const ids = selectTaskSummaries(tasks).map((row) => row.id)
    expect(ids[0]).toBe("fresh-queued")
    expect(ids).toContain("old-running")
    expect(ids.filter((id) => id.startsWith("done-"))).toHaveLength(20)
    expect(selectTaskSummaries(tasks).find((row) => row.id === "fresh-queued")?.status).toBe("queued")
  })
})
