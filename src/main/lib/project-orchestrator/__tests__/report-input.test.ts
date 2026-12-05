import { describe, expect, it } from "vitest"
import { normalizeReportStatus, normalizeTaskReportInput, normalizeTestResult } from "../report-input"
import { taskReportSchema } from "../types"

describe("task_report input as agents actually send it", () => {
  it("reads free-text test results into pass / fail / skipped and keeps the wording", () => {
    expect(normalizeTestResult("pass")).toEqual({ result: "pass", original: null })
    expect(normalizeTestResult("pass (30/30)")).toEqual({ result: "pass", original: "pass (30/30)" })
    expect(normalizeTestResult("pass — 74/74 (terminal.spec 12/12)").result).toBe("pass")
    expect(normalizeTestResult("65/68 pass. telegram.spec.ts:57 fails on mobile-nav padding").result).toBe("fail")
    expect(normalizeTestResult("2 failed, 10 passed").result).toBe("fail")
    expect(normalizeTestResult("skipped: no browser").result).toBe("skipped")
    expect(normalizeTestResult("175/175").result).toBe("pass")
    expect(normalizeTestResult(undefined)).toEqual({ result: "skipped", original: null })
  })

  it("accepts a string where a list was asked for, and splits it", () => {
    const input = normalizeTaskReportInput({ status: "completed", summary: "s", nextSteps: "- Ship it\n- Tell the owner", filesChanged: "a.ts" })
    expect(input.nextSteps).toEqual(["Ship it", "Tell the owner"])
    expect(input.filesChanged).toEqual(["a.ts"])
  })

  it("accepts tests as strings or loose objects, and puts the original result into the notes", () => {
    const input = normalizeTaskReportInput({
      status: "completed", summary: "s",
      tests: ["npm test: pass (30/30)", { command: "playwright", result: "65/68 pass, 3 fail", notes: "mobile nav" }, { name: "lint", status: "ok" }],
    })
    expect(input.tests).toEqual([
      { command: "npm test: pass (30/30)", result: "pass", notes: "npm test: pass (30/30)" },
      { command: "playwright", result: "fail", notes: "mobile nav — 65/68 pass, 3 fail" },
      { command: "lint", result: "pass", notes: "ok" },
    ])
  })

  it("reads free-text statuses (\"received\", \"done ✅\") and never rejects a report for one", () => {
    expect(normalizeReportStatus("completed")).toBe("completed")
    expect(normalizeReportStatus("received")).toBe("completed")
    expect(normalizeReportStatus("done ✅")).toBe("completed")
    expect(normalizeReportStatus("Blocked on the API key")).toBe("blocked")
    expect(normalizeReportStatus("partially done")).toBe("partial")
    expect(normalizeReportStatus("who knows")).toBe("partial")
    expect(normalizeReportStatus(undefined)).toBe("partial")
  })

  it("clips what is too long instead of failing, and the result always passes the strict schema", () => {
    const input = normalizeTaskReportInput({
      status: "pass", summary: "x".repeat(9_000), nextSteps: ["y".repeat(2_000)],
      tests: [{ command: "c".repeat(900), result: "pass", notes: "n".repeat(3_000) }],
    })
    const report = taskReportSchema.parse({ ...input, generated: false })
    expect(report.summary.length).toBeLessThanOrEqual(8_000)
    expect(report.nextSteps[0]!.length).toBeLessThanOrEqual(1_000)
    expect(report.tests[0]!.command.length).toBeLessThanOrEqual(500)
    expect(report.tests[0]!.notes!.length).toBeLessThanOrEqual(2_000)
  })

  it("passes a well-formed report through unchanged", () => {
    const sent = { status: "completed", summary: "Done", filesChanged: ["a.ts"], tests: [{ command: "npm test", result: "pass" }], nextSteps: ["Merge"] }
    expect(taskReportSchema.parse({ ...normalizeTaskReportInput(sent), generated: false })).toMatchObject(sent)
  })
})
