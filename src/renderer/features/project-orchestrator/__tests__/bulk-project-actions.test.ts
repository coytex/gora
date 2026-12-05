import { describe, expect, it, vi } from "vitest"
import { archiveProjectsInBulk, restoreProjectsInBulk, summarizeProjectDeletes } from "../bulk-project-actions"

describe("bulk project actions", () => {
  it("archives only what is not archived yet, with one undo that restores the batch once", () => {
    const archived = new Set(["p2"])
    const removeUndo = vi.fn()
    let undo: () => void = () => {}
    const ids = archiveProjectsInBulk(["p1", "p2", "p3", "p1"], {
      isArchived: (id) => archived.has(id),
      setArchived: (id, on) => { if (on) archived.add(id); else archived.delete(id) },
      pushUndo: () => removeUndo,
      showUndoToast: (count, run) => { expect(count).toBe(2); undo = run },
    })
    expect(ids).toEqual(["p1", "p3"])
    expect([...archived].sort()).toEqual(["p1", "p2", "p3"])
    undo()
    undo()
    expect(removeUndo).toHaveBeenCalledTimes(1)
    // p2 was archived before the batch and stays so
    expect([...archived]).toEqual(["p2"])
  })

  it("restores only the archived ones", () => {
    const archived = new Set(["p2"])
    expect(restoreProjectsInBulk(["p1", "p2"], { isArchived: (id) => archived.has(id), setArchived: (id) => archived.delete(id) })).toEqual(["p2"])
    expect(archived.size).toBe(0)
  })

  it("summarizes the per-project results of a delete", () => {
    const summary = summarizeProjectDeletes([
      { id: "a", name: "A", status: "deleted", folder: "trashed", worktreesKept: 1 },
      { id: "b", name: "B", status: "deleted", folder: "outside", worktreesKept: 0 },
      { id: "c", name: "C", status: "busy", folder: null, worktreesKept: 0 },
      { id: "d", name: null, status: "failed", folder: null, worktreesKept: 0 },
      { id: "e", name: "E", status: "deleted", folder: "refused", worktreesKept: 0 },
    ], true)
    expect(summary).toEqual({ deletedIds: ["a", "b", "e"], trashedCount: 1, keptOnDisk: ["B", "E"], worktreesKept: 1, busy: ["C"], failed: ["d"] })
    expect(summarizeProjectDeletes([{ id: "a", name: "A", status: "deleted", folder: "kept", worktreesKept: 2 }], false))
      .toMatchObject({ keptOnDisk: [], worktreesKept: 0, trashedCount: 0 })
  })
})
