/**
 * chats.delete removes a chat's worktree folder only when asked (deleteFiles: true). The delete dialogs keep it
 * by default («Также удалить с диска папку worktree» unchecked, and the Projects bulk delete always): a worktree
 * can hold uncommitted work. SQLite: Electron's Node.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const git = vi.hoisted(() => ({ removeWorktree: vi.fn(async () => ({ success: true })) }))
vi.mock("../../git", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../git")>()),
  removeWorktree: git.removeWorktree,
}))

describe.skipIf(!process.versions.electron)("chats.delete and the worktree folder", () => {
  let profileRoot: string
  let db: typeof import("../../db")
  let caller: any

  const exists = (id: string) => db.getDatabase().select().from(db.chats).all().some((chat: any) => chat.id === id)

  beforeAll(async () => {
    profileRoot = mkdtempSync(join(tmpdir(), "gora-delete-worktree-"))
    const { installRuntime } = await import("../../../runtime")
    const { createTestRuntime } = await import("../../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot }))
    db = await import("../../db")
    db.initDatabase()
    const now = new Date()
    db.getDatabase().insert(db.projects).values({ id: "p", name: "P", path: "/tmp/p", createdAt: now, updatedAt: now }).run()
    for (const id of ["keep", "remove"]) {
      db.getDatabase().insert(db.chats).values({ id, name: id, projectId: "p", branch: `gora/${id}`, worktreePath: `/tmp/p-wt/${id}`, createdAt: now, updatedAt: now }).run()
    }
    const { chatsRouter } = await import("../routers/chats")
    const { createHeadlessContext } = await import("../index")
    caller = chatsRouter.createCaller(createHeadlessContext("test"))
  })

  beforeEach(() => git.removeWorktree.mockClear())

  afterAll(() => {
    db.closeDatabase()
    rmSync(profileRoot, { recursive: true, force: true })
  })

  it("keeps the worktree folder without deleteFiles (the default)", async () => {
    const result = await caller.delete({ id: "keep" })
    expect(result).toMatchObject({ deletedChat: true, deletedFiles: false })
    expect(exists("keep")).toBe(false)
    expect(git.removeWorktree).not.toHaveBeenCalled()
  })

  it("removes the worktree folder with deleteFiles: true", async () => {
    await caller.delete({ id: "remove", deleteFiles: true })
    expect(exists("remove")).toBe(false)
    expect(git.removeWorktree).toHaveBeenCalledWith("/tmp/p", "/tmp/p-wt/remove")
  })
})
