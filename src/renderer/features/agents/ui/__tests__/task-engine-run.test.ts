import { describe, expect, it } from "vitest"
import { pickTaskRun, type TaskRunEngine } from "../task-engine-run"

const run = (patch: Partial<TaskRunEngine>): TaskRunEngine => ({ runId: "r", taskKey: "k", provider: "kimi", model: null, effort: null, startedAt: 1_000, ...patch })

describe("the run of a Task row", () => {
  it("matches by the call's key; no key or no run: nothing", () => {
    const runs = [run({ runId: "a", taskKey: "a1" }), run({ runId: "b", taskKey: "b1" })]
    expect(pickTaskRun(runs, "b1", null)?.runId).toBe("b")
    expect(pickTaskRun(runs, "zz", null)).toBeNull()
    expect(pickTaskRun(runs, undefined, null)).toBeNull()
    expect(pickTaskRun(undefined, "a1", null)).toBeNull()
  })

  it("a reused key goes to the run nearest to the row's start", () => {
    const runs = [run({ runId: "old", startedAt: 1_000 }), run({ runId: "new", startedAt: 9_000 })]
    expect(pickTaskRun(runs, "k", 1_200)?.runId).toBe("old")
    expect(pickTaskRun(runs, "k", 8_000)?.runId).toBe("new")
  })

  it("a reused key without the row's start time is ambiguous: no run rather than a wrong one", () => {
    const runs = [run({ runId: "t1", startedAt: 1_000 }), run({ runId: "t2", startedAt: 9_000 })]
    expect(pickTaskRun(runs, "k", null)).toBeNull()
    expect(pickTaskRun([run({ runId: "only" })], "k", null)?.runId).toBe("only")
  })
})
