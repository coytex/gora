import { describe, expect, it } from "vitest"
import { runNoticeFor } from "../run-replay"

const run = (over: Record<string, unknown>) => ({ id: "r1", status: "failed", errorText: null, uncertainty: null, finishedAt: 5, updatedAt: 4, ...over }) as any

describe("runNoticeFor a failed run", () => {
  it("is a failed notice carrying the provider's message", () => {
    expect(runNoticeFor(run({ errorText: "HTTP 402" }))).toEqual({ runId: "r1", status: "failed", reason: "HTTP 402", at: 5 })
  })
  it("is nothing for a failed run that left no message, or for a completed one", () => {
    expect(runNoticeFor(run({}))).toBeNull()
    expect(runNoticeFor(run({ status: "completed", errorText: "x" }))).toBeNull()
  })
})
