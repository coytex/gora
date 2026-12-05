/**
 * Bulk archive and bulk delete from the Projects multi-select (the flows the sidebar wires): main and task chats
 * are filtered out, archiving asks first when terminals or worktrees are involved, the batch goes on the ⌘Z stack
 * with one undo toast, the open chat follows the auto-advance setting, and deleting asks first and names the
 * worktree folders that stay on disk.
 */
import { describe, expect, it, vi } from "vitest"
import {
  archiveChatsInBulk,
  chatAfterArchive,
  deleteChatsInBulk,
  summarizeArchiveRisk,
  type BulkArchiveDeps,
  type BulkDeleteDeps,
} from "../bulk-chat-actions"

const MAIN = new Set(["main"])
const TASKS = new Set(["task"])

function archiveDeps(over: Partial<BulkArchiveDeps> = {}) {
  const undoStack: string[][] = []
  const toasts: { count: number; undo: () => void }[] = []
  const deps: BulkArchiveDeps = {
    mainChatIds: MAIN,
    taskChatIds: TASKS,
    isWorktreeChat: (id) => id.startsWith("wt"),
    fetchSessionCount: vi.fn(async () => 0),
    fetchWorktreeStatus: vi.fn(async (id: string) => ({ hasWorktree: id.startsWith("wt"), uncommittedCount: 0 })),
    confirm: vi.fn(async () => true),
    archiveBatch: vi.fn(async () => []),
    onFailed: vi.fn(),
    onArchived: vi.fn(),
    restore: vi.fn(async () => {}),
    pushUndo: vi.fn((ids: string[]) => {
      undoStack.push(ids)
      return () => { undoStack.splice(undoStack.indexOf(ids), 1) }
    }),
    showUndoToast: vi.fn((count: number, undo: () => void) => { toasts.push({ count, undo }) }),
    ...over,
  }
  return { deps, undoStack, toasts }
}

describe("bulk archive", () => {
  it("archives only the user's chats, in one call, without asking when nothing is at risk", async () => {
    const { deps } = archiveDeps()
    expect(await archiveChatsInBulk(["c1", "main", "task", "c2", "c1"], deps)).toBe("archived")
    expect(deps.archiveBatch).toHaveBeenCalledWith(["c1", "c2"])
    expect(deps.confirm).not.toHaveBeenCalled()
    expect(deps.onArchived).toHaveBeenCalledWith(["c1", "c2"])
  })

  it("does nothing for a selection of main and task chats only", async () => {
    const { deps } = archiveDeps()
    expect(await archiveChatsInBulk(["main", "task"], deps)).toBe("empty")
    expect(deps.archiveBatch).not.toHaveBeenCalled()
  })

  it("asks first when a worktree chat has running terminals, and archives nothing on Cancel", async () => {
    const confirm = vi.fn(async () => false)
    const { deps } = archiveDeps({ confirm, fetchSessionCount: vi.fn(async () => 2), fetchWorktreeStatus: vi.fn(async (id: string) => ({ hasWorktree: id.startsWith("wt"), uncommittedCount: id === "wt1" ? 3 : 0 })) })
    expect(await archiveChatsInBulk(["c1", "wt1"], deps)).toBe("cancelled")
    // Local chats share their terminals and are not counted, as for one chat
    expect(deps.fetchSessionCount).toHaveBeenCalledTimes(1)
    expect(deps.fetchSessionCount).toHaveBeenCalledWith("wt1")
    expect(confirm).toHaveBeenCalledWith({ processCount: 2, worktreeCount: 1, uncommittedCount: 3, uncheckedCount: 0 }, 2)
    expect(deps.archiveBatch).not.toHaveBeenCalled()
  })

  it("treats a chat it could not check as risky", async () => {
    const { deps } = archiveDeps({ fetchWorktreeStatus: vi.fn(async () => { throw new Error("offline") }) })
    await archiveChatsInBulk(["c1"], deps)
    expect(deps.confirm).toHaveBeenCalledWith(expect.objectContaining({ uncheckedCount: 1 }), 1)
  })

  it("puts the batch on the ⌘Z stack and one toast; the toast's undo restores every chat once", async () => {
    const { deps, undoStack, toasts } = archiveDeps()
    await archiveChatsInBulk(["c1", "c2"], deps)
    expect(undoStack).toEqual([["c1", "c2"]])
    expect(toasts).toHaveLength(1)
    expect(toasts[0]!.count).toBe(2)
    toasts[0]!.undo()
    toasts[0]!.undo()
    expect(deps.restore).toHaveBeenCalledTimes(1)
    expect(deps.restore).toHaveBeenCalledWith(["c1", "c2"])
    expect(undoStack).toEqual([])
  })

  it("reports a server failure and leaves the undo stack alone", async () => {
    const { deps, undoStack } = archiveDeps({ archiveBatch: vi.fn(async () => { throw new Error("NOT_FOUND") }) })
    expect(await archiveChatsInBulk(["c1"], deps)).toBe("failed")
    expect(deps.onFailed).toHaveBeenCalled()
    expect(deps.onArchived).not.toHaveBeenCalled()
    expect(undoStack).toEqual([])
  })

  it("sums the risk over the batch", () => {
    expect(summarizeArchiveRisk([
      { sessionCount: 1, worktree: { hasWorktree: true, uncommittedCount: 2 } },
      { sessionCount: 0, worktree: { hasWorktree: false, uncommittedCount: 0 }, unchecked: true },
    ])).toEqual({ processCount: 1, worktreeCount: 1, uncommittedCount: 2, uncheckedCount: 1 })
  })
})

describe("the open chat after a bulk archive", () => {
  const order = ["a", "b", "c", "d"]
  it("follows «next», skipping the rest of the batch", () => {
    expect(chatAfterArchive({ order, archived: new Set(["b", "c"]), selectedChatId: "b", previousChatId: null, target: "next" })).toBe("d")
    expect(chatAfterArchive({ order, archived: new Set(["c", "d"]), selectedChatId: "c", previousChatId: null, target: "next" })).toBeNull()
  })
  it("follows «previous» unless it was archived too, and «close» closes", () => {
    expect(chatAfterArchive({ order, archived: new Set(["b"]), selectedChatId: "b", previousChatId: "a", target: "previous" })).toBe("a")
    expect(chatAfterArchive({ order, archived: new Set(["a", "b"]), selectedChatId: "b", previousChatId: "a", target: "previous" })).toBeNull()
    expect(chatAfterArchive({ order, archived: new Set(["b"]), selectedChatId: "b", previousChatId: "a", target: "close" })).toBeNull()
  })
  it("leaves the open chat alone when it is not in the batch", () => {
    expect(chatAfterArchive({ order, archived: new Set(["b"]), selectedChatId: "a", previousChatId: null, target: "next" })).toBeUndefined()
  })
})

describe("bulk delete", () => {
  function deleteDeps(over: Partial<BulkDeleteDeps> = {}) {
    const deps: BulkDeleteDeps = {
      mainChatIds: MAIN,
      taskChatIds: TASKS,
      isWorktreeChat: (id) => id.startsWith("wt"),
      confirm: vi.fn(async () => true),
      onHidden: vi.fn(),
      scheduleDelete: vi.fn(),
      ...over,
    }
    return deps
  }

  it("asks first, naming the worktree chats whose folders stay, then hides and schedules the delete", async () => {
    const deps = deleteDeps()
    expect(await deleteChatsInBulk(["c1", "wt1", "main", "task"], deps)).toBe(true)
    expect(deps.confirm).toHaveBeenCalledWith(2, 1)
    expect(deps.onHidden).toHaveBeenCalledWith(["c1", "wt1"])
    expect(deps.scheduleDelete).toHaveBeenCalledWith(["c1", "wt1"])
  })

  it("deletes nothing on Cancel or for main and task chats only", async () => {
    const cancelled = deleteDeps({ confirm: vi.fn(async () => false) })
    expect(await deleteChatsInBulk(["c1"], cancelled)).toBe(false)
    expect(cancelled.scheduleDelete).not.toHaveBeenCalled()
    const none = deleteDeps()
    expect(await deleteChatsInBulk(["main", "task"], none)).toBe(false)
    expect(none.confirm).not.toHaveBeenCalled()
  })
})
