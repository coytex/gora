import { describe, expect, it } from "vitest"
import { classifyUnreportedTurn, EMPTY_RESULT_MAX_CHARS, formatTaskUpdate, statusAfterTurn } from "../brief"

const base = { submitted: false, filesChanged: 0, assistantText: "", mode: "agent" as const, provider: "claude-code" }

describe("classifyUnreportedTurn: when a turn without task_report is not a result (rt #1, #8)", () => {
  it("a submitted report is always a result", () => {
    expect(classifyUnreportedTurn({ ...base, submitted: true })).toBeNull()
  })
  it("changes of its own do not make a turn without a report a result: WIP commits are not finished work", () => {
    expect(classifyUnreportedTurn({ ...base, filesChanged: 2, assistantText: "ok" })).toBe("no_report")
    expect(classifyUnreportedTurn({ ...base, provider: "kimi", filesChanged: 2, assistantText: "ok" })).toBe("no_report")
  })
  it("no report and no change is not done", () => {
    expect(classifyUnreportedTurn({ ...base, assistantText: "Waiting for CI, then I will report back to you." })).toBe("no_report")
    expect(classifyUnreportedTurn({ ...base, assistantText: "x".repeat(EMPTY_RESULT_MAX_CHARS + 50) })).toBe("no_report")
  })
  it("one short line from a non-Claude (ACP or local) engine is an empty result", () => {
    expect(classifyUnreportedTurn({ ...base, provider: "kimi", assistantText: "I'll start by reading the files." })).toBe("empty_result")
    expect(classifyUnreportedTurn({ ...base, provider: "acp:local-qwen", assistantText: "" })).toBe("empty_result")
  })
  it("a read-only task's written answer is not a result either: the report is what ends a task", () => {
    expect(classifyUnreportedTurn({ ...base, mode: "plan", assistantText: "y".repeat(EMPTY_RESULT_MAX_CHARS + 1) })).toBe("no_report")
    expect(classifyUnreportedTurn({ ...base, mode: "plan", assistantText: "ok" })).toBe("no_report")
  })
  it("a question that timed out beats everything: the task is waiting, not finished", () => {
    expect(classifyUnreportedTurn({ ...base, filesChanged: 3, assistantText: "z".repeat(1000), questionExpired: true })).toBe("question_expired")
  })
})

describe("statusAfterTurn", () => {
  const report = (status: "completed" | "partial" | "blocked") => ({ status, summary: "s", filesChanged: [], tests: [], nextSteps: [] })
  it("keeps the old outcomes", () => {
    expect(statusAfterTurn({ turnFailed: true, report: null })).toBe("failed")
    expect(statusAfterTurn({ turnFailed: false, report: report("blocked") })).toBe("needs_input")
    expect(statusAfterTurn({ turnFailed: false, report: report("completed") })).toBe("done")
    expect(statusAfterTurn({ turnFailed: false, report: report("partial") })).toBe("done")
  })
  it("a clean turn without a result needs input", () => {
    expect(statusAfterTurn({ turnFailed: false, report: null, unreported: "no_report" })).toBe("needs_input")
    expect(statusAfterTurn({ turnFailed: false, report: null, unreported: "question_expired" })).toBe("needs_input")
  })
  it("a clean turn with nothing flagged is done (its own changes)", () => {
    expect(statusAfterTurn({ turnFailed: false, report: null, unreported: null })).toBe("done")
  })
  it("a failure is still a failure", () => {
    expect(statusAfterTurn({ turnFailed: true, report: null, unreported: "no_report" })).toBe("failed")
  })
})

describe("the update for a task parked without a result", () => {
  it("says it is not done and does not repeat the generated report", () => {
    const text = formatTaskUpdate({
      id: "t1", title: "T", provider: "kimi", model: null, status: "needs_input", lastError: "x", report: null,
      unreported: "Empty result: ... the task is NOT done.\nThe agent did not call task_report. Its last message:\n\nI'll start by",
    })
    expect(text).toContain("is needs input")
    expect(text).toContain("NOT done")
    expect(text.match(/did not call task_report/g)).toHaveLength(1)
  })
})
