import { describe, expect, it } from "vitest"
import { shouldFoldEmptyHubTasks } from "./hub-tasks-panel"

describe("shouldFoldEmptyHubTasks", () => {
  const base = { open: true, running: 0, finished: 0, alreadyFolded: false }
  it("folds an open panel without any tasks", () => {
    expect(shouldFoldEmptyHubTasks(base)).toBe(true)
  })
  it("keeps the panel when there are running or finished tasks", () => {
    expect(shouldFoldEmptyHubTasks({ ...base, running: 1 })).toBe(false)
    expect(shouldFoldEmptyHubTasks({ ...base, finished: 2 })).toBe(false)
  })
  it("does nothing for a closed panel or after it was folded once", () => {
    expect(shouldFoldEmptyHubTasks({ ...base, open: false })).toBe(false)
    expect(shouldFoldEmptyHubTasks({ ...base, alreadyFolded: true })).toBe(false)
  })
})
