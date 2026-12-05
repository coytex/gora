import { describe, expect, it } from "vitest"
import { agoOf, branchShown, counts, durationOf, failedCount, filterRows, hasSavings, presentStatuses, splitRows, STATUS_DOT, tokensText, yamlSnippet, type VerifyRowView } from "./verify-model"

const row = (over: Partial<VerifyRowView>): VerifyRowView => ({ id: "a", adhoc: false, defined: true, command: "npm test", status: "pass", lastRunAt: 0, durationMs: 1000, runId: "r", evidence: null, hits: 0, savedMs: 0, flaky7d: 0, branch: "main", owner: "c1", inputCount: 1, history: [], reasonHint: null, ...over })

describe("verify view model", () => {
  it("words ages and sizes", () => {
    const now = 100 * 3600_000
    expect(agoOf(now - 20_000, now)).toEqual({ key: "now", n: 0 })
    expect(agoOf(now - 14 * 60_000, now)).toEqual({ key: "min", n: 14 })
    expect(agoOf(now - 5 * 3600_000, now)).toEqual({ key: "hour", n: 5 })
    expect(agoOf(now - 72 * 3600_000, now)).toEqual({ key: "day", n: 3 })
    expect(agoOf(null, now)).toBeNull()
    expect(durationOf(420)).toEqual({ key: "ms", n: 420 })
    expect(durationOf(45_000)).toEqual({ key: "s", n: 45 })
    expect(durationOf(300_000)).toEqual({ key: "min", n: 5 })
    expect(durationOf(null)).toBeNull()
    expect(tokensText(180_000)).toBe("180k")
    expect(tokensText(1_500_000)).toBe("1.5M")
  })
  it("filters by status, branch and task, and splits one-off commands", () => {
    const rows = [row({ id: "a", status: "fail" }), row({ id: "b", status: "timeout" }), row({ id: "c", branch: "dev", owner: "c2" }), row({ id: "adhoc:1", adhoc: true })]
    expect(filterRows(rows, { status: "fail", branch: "", owner: null }).map((r) => r.id)).toEqual(["a", "b"])
    expect(filterRows(rows, { status: "all", branch: "dev", owner: null }).map((r) => r.id)).toEqual(["c"])
    expect(filterRows(rows, { status: "all", branch: "", owner: "c2" }).map((r) => r.id)).toEqual(["c"])
    expect(splitRows(rows).adhoc.map((r) => r.id)).toEqual(["adhoc:1"])
    expect(counts(rows)).toEqual({ ok: 1, total: 3 })
  })
  it("writes a yaml snippet an owner can complete", () => {
    expect(yamlSnippet({ id: "adhoc:ab12cd34", command: "npm run build" })).toBe('  - id: check-ab12cd34\n    command: npm run build\n    inputs: ["**"]   # narrow to what this check reads\n')
    expect(yamlSnippet({ id: "x", command: 'node -e "1"' })).toContain('command: "node -e \\"1\\""')
  })
  it("counts failures, hides empty savings and one-choice filters, and shows a branch only when it differs", () => {
    const rows = [row({ id: "a", status: "fail" }), row({ id: "b", status: "timeout" }), row({ id: "c" }), row({ id: "adhoc:1", adhoc: true, status: "fail" })]
    expect(failedCount(rows)).toBe(2)
    expect(hasSavings({ savedMs: 0, hitRatePct: 0 })).toBe(false)
    expect(hasSavings({ savedMs: 5, hitRatePct: 0 })).toBe(true)
    expect(presentStatuses([row({}), row({ id: "x" })])).toEqual(["pass"])
    expect(branchShown("main", "main")).toBe("")
    expect(branchShown("dev", "main")).toBe("dev")
  })
  it("tells the dots apart by shape, and fail is vivid", () => {
    expect(STATUS_DOT.never).toMatch(/border/)
    expect(STATUS_DOT.stale).not.toBe(STATUS_DOT.never)
    expect(STATUS_DOT.fail).toBe("bg-red-500")
    expect(new Set(Object.values(STATUS_DOT)).size).toBe(6) // timeout shares the red of fail; the tooltip names it
  })
})
