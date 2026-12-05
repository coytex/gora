import { describe, expect, it } from "vitest"
import { deriveWorkspaceStatus } from "../derive-status"
import { mergeNeedsInput, mergeWorking } from "../merge-activity"

describe("the board merges the server's activity", () => {
  const none = new Set<string>()
  const status = (id: string, local: string[], activity: { working: string[]; needsInput: string[] } | undefined) =>
    deriveWorkspaceStatus(id, {
      workspacesLoading: mergeWorking(local, activity),
      workspacesWithPendingQuestions: mergeNeedsInput([], activity),
      workspacesWithPendingApprovals: none,
    })

  it("a chat only the server knows is in progress, not done", () => {
    expect(status("c", [], undefined)).toBe("done")
    expect(status("c", [], { working: ["c"], needsInput: [] })).toBe("in-progress")
  })

  it("keeps what this window knows and does not duplicate", () => {
    expect([...mergeWorking(["a", "b"], { working: ["b", "c"], needsInput: [] })].sort()).toEqual(["a", "b", "c"])
  })

  it("a task waiting for an answer is needs-input, ahead of working", () => {
    expect(status("c", ["c"], { working: [], needsInput: ["c"] })).toBe("needs-input")
  })

  it("works without a server answer (older server, still loading)", () => {
    expect([...mergeWorking(["a"], undefined)]).toEqual(["a"])
    expect([...mergeNeedsInput(["q"], undefined)]).toEqual(["q"])
  })
})
