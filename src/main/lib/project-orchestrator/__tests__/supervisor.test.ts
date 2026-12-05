import { describe, expect, it } from "vitest"
import { median, SILENT_CRITICAL_MS, SLOW_MIN_MS, SUPERVISOR_RENOTIFY_MS, superviseProject, type SupervisedTask } from "../supervisor"

const NOW = 10_000_000_000
const task = (patch: Partial<SupervisedTask> = {}): SupervisedTask => ({
  id: "t1", title: "Build API", provider: "claude-code", status: "running", startedAt: NOW - 60_000, lastActivityAt: NOW - 30_000, downstream: 0, quiet: false, ...patch,
})
const snapshot = (tasks: SupervisedTask[], extra: Partial<Parameters<typeof superviseProject>[0]> = {}) => ({
  now: NOW, tasks, finishedDurationsMs: [], limitedProviders: new Map<string, number | null>(), escalated: [], notified: new Map<string, number>(), ...extra,
})

describe("supervisor", () => {
  it("flags a critical-path task that has been silent, with a turn for the main agent", () => {
    const findings = superviseProject(snapshot([task({ downstream: 3, lastActivityAt: NOW - SILENT_CRITICAL_MS - 1 })]))
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ key: "silent:t1", decision: true })
    expect(findings[0]!.text).toContain("3 task(s) wait behind it")
  })

  it("leaves a silent task that nothing waits for, or one that is quiet by design", () => {
    expect(superviseProject(snapshot([task({ downstream: 0, lastActivityAt: NOW - 3_600_000 })]))).toEqual([])
    expect(superviseProject(snapshot([task({ downstream: 2, lastActivityAt: NOW - 3_600_000, quiet: true })]))).toEqual([])
  })

  it("flags a task far past the median of its finished siblings, without costing a turn", () => {
    const hour = 3_600_000
    const slow = task({ startedAt: NOW - 3 * hour })
    const findings = superviseProject(snapshot([slow], { finishedDurationsMs: [20 * 60_000, 25 * 60_000, 30 * 60_000] }))
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ key: "slow:t1", decision: false })
  })

  it("needs enough finished siblings and a minimum age before calling a task slow", () => {
    expect(superviseProject(snapshot([task({ startedAt: NOW - 3_600_000 * 3 })], { finishedDurationsMs: [60_000, 70_000] }))).toEqual([])
    expect(superviseProject(snapshot([task({ startedAt: NOW - SLOW_MIN_MS + 60_000 })], { finishedDurationsMs: [60_000, 70_000, 80_000] }))).toEqual([])
  })

  it("groups the tasks under a provider that became limited into one finding", () => {
    const findings = superviseProject(snapshot(
      [task({ id: "a", title: "A" }), task({ id: "b", title: "B", status: "queued" }), task({ id: "c", title: "C", provider: "codex" })],
      { limitedProviders: new Map([["claude-code", null]]) },
    ))
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ key: "limited:claude-code", decision: true })
    expect(findings[0]!.text).toContain('"A"')
    expect(findings[0]!.text).toContain('"B"')
    expect(findings[0]!.text).not.toContain('"C"')
  })

  it("reports a question that went to the owner as a fact, not a turn", () => {
    const findings = superviseProject(snapshot([], { escalated: [{ taskId: "t9", title: "Deploy", question: "Which region?" }] }))
    expect(findings).toEqual([expect.objectContaining({ key: "escalated:t9", decision: false })])
  })

  it("never tells the same finding twice in a row, only again after a long time", () => {
    const silent = task({ downstream: 1, lastActivityAt: NOW - SILENT_CRITICAL_MS - 1 })
    expect(superviseProject(snapshot([silent], { notified: new Map([["silent:t1", NOW - 60_000]]) }))).toEqual([])
    expect(superviseProject(snapshot([silent], { notified: new Map([["silent:t1", NOW - SUPERVISOR_RENOTIFY_MS - 1]]) }))).toHaveLength(1)
  })

  it("median", () => {
    expect(median([])).toBeNull()
    expect(median([3, 1, 2])).toBe(2)
    expect(median([1, 2, 3, 10])).toBe(2.5)
  })
})
