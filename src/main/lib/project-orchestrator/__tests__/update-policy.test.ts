import { describe, expect, it } from "vitest"
import { actionableNextSteps, isNonActionStep, updateNeedsDecision } from "../update-policy"
import type { TaskReport } from "../types"

const report = (patch: Partial<TaskReport> = {}): TaskReport => ({ status: "completed", summary: "ok", filesChanged: [], tests: [], nextSteps: [], ...patch })
const done = (patch: Partial<TaskReport> = {}, branch: string | null = null) => ({ status: "done" as const, report: report(patch), branch })

describe("which task updates need the orchestrator", () => {
  it("a clean finish needs none", () => {
    expect(updateNeedsDecision(done())).toBe(false)
    expect(updateNeedsDecision(done({ filesChanged: ["a.ts"], tests: [{ command: "npm test", result: "pass" }] }))).toBe(false)
  })

  it("failed, stuck and waiting tasks always do", () => {
    for (const status of ["failed", "needs_input", "stalled", "queued", "running"] as const) {
      expect(updateNeedsDecision({ status, report: report(), branch: null })).toBe(true)
    }
  })

  it("so does a finish with anything to look at", () => {
    expect(updateNeedsDecision(done({ status: "partial" }))).toBe(true)
    expect(updateNeedsDecision(done({ status: "blocked" }))).toBe(true)
    expect(updateNeedsDecision(done({ nextSteps: ["Check the flag"] }))).toBe(true)
    expect(updateNeedsDecision(done({ tests: [{ command: "npm test", result: "fail" }] }))).toBe(true)
    expect(updateNeedsDecision(done({ generated: true }))).toBe(true)
    expect(updateNeedsDecision({ status: "done", report: null, branch: null })).toBe(true)
  })

  it("and finished work on a branch, which still has to be reviewed and integrated", () => {
    expect(updateNeedsDecision(done({ filesChanged: ["a.ts"] }, "task/pagination"))).toBe(true)
    // A branch with nothing changed (research, an ops task) needs nothing.
    expect(updateNeedsDecision(done({}, "task/ops"))).toBe(false)
  })

  it("and a note, a limit, an unreported turn or an earlier report", () => {
    expect(updateNeedsDecision(done(), { note: "2 queued task(s) wait for it" })).toBe(true)
    expect(updateNeedsDecision(done(), { limit: "limited" })).toBe(true)
    expect(updateNeedsDecision(done(), { unreported: "no report" })).toBe(true)
    expect(updateNeedsDecision(done(), { earlierReport: true })).toBe(true)
  })

  it("next steps that ask for nothing do not make an update a decision", () => {
    const filler = [
      "Push не выполнялся по условию задачи",
      "Перевыкат CRM не требуется",
      "Продуктовых next steps нет",
      "Optionally remove the stray directory",
      "Nothing further",
    ]
    for (const step of filler) expect(isNonActionStep(step), step).toBe(true)
    expect(updateNeedsDecision(done({ nextSteps: filler }))).toBe(false)
    expect(actionableNextSteps([...filler, "Задеплоить фикс на прод"])).toEqual(["Задеплоить фикс на прод"])
    expect(updateNeedsDecision(done({ nextSteps: [...filler, "Задеплоить фикс на прод"] }))).toBe(true)
  })

  it("with every test green, a routine follow-up is no decision; one that names the owner still is", () => {
    const tests = [{ command: "npm test", result: "pass" as const }]
    expect(updateNeedsDecision(done({ tests, nextSteps: ["Повторить journal --flush"] }))).toBe(false)
    expect(updateNeedsDecision(done({ nextSteps: ["Повторить journal --flush"] }))).toBe(true)
    expect(updateNeedsDecision(done({ tests, nextSteps: ["Нужно решение владельца: выкатывать ли на прод"] }))).toBe(true)
    expect(updateNeedsDecision(done({ tests: [...tests, { command: "lint", result: "fail" }], nextSteps: ["Повторить journal --flush"] }))).toBe(true)
    expect(updateNeedsDecision(done({ status: "partial", tests, nextSteps: ["x"] }))).toBe(true)
  })
})
