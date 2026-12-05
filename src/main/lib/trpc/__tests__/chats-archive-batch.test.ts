/**
 * Bulk archive from the Projects sidebar multi-select: chats.archiveBatch archives the user's chats in one call,
 * chats.restore (the undo) brings each back, and a project's main chat is never archived. SQLite: Electron's Node.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

describe.skipIf(!process.versions.electron)("chats.archiveBatch", () => {
  let profileRoot: string
  let db: typeof import("../../db")
  let caller: any

  const archivedAt = (id: string) => db.getDatabase().select().from(db.chats).all().find((chat: any) => chat.id === id)?.archivedAt ?? null

  beforeAll(async () => {
    profileRoot = mkdtempSync(join(tmpdir(), "gora-archive-batch-"))
    const { installRuntime } = await import("../../../runtime")
    const { createTestRuntime } = await import("../../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot }))
    db = await import("../../db")
    db.initDatabase()
    const now = new Date()
    db.getDatabase().insert(db.projects).values({ id: "p", name: "P", path: "/tmp/p", createdAt: now, updatedAt: now }).run()
    for (const id of ["c1", "c2", "c3"]) {
      db.getDatabase().insert(db.chats).values({ id, name: id, projectId: "p", createdAt: now, updatedAt: now }).run()
    }
    db.getDatabase().insert(db.chats).values({ id: "main", name: "Main", projectId: "p", kind: "project", createdAt: now, updatedAt: now }).run()
    const { chatsRouter } = await import("../routers/chats")
    const { createHeadlessContext } = await import("../index")
    caller = chatsRouter.createCaller(createHeadlessContext("test"))
  })

  afterAll(() => {
    db.closeDatabase()
    rmSync(profileRoot, { recursive: true, force: true })
  })

  it("archives the selected chats together and restores them on undo", async () => {
    const archived = await caller.archiveBatch({ chatIds: ["c1", "c3"] })
    expect(archived.map((chat: any) => chat.id).sort()).toEqual(["c1", "c3"])
    expect(archivedAt("c1")).not.toBeNull()
    expect(archivedAt("c2")).toBeNull()
    expect(archivedAt("c3")).not.toBeNull()

    await Promise.all(["c1", "c3"].map((id) => caller.restore({ id })))
    expect(archivedAt("c1")).toBeNull()
    expect(archivedAt("c3")).toBeNull()
  })

  it("refuses a batch that contains a project's main chat and archives nothing", async () => {
    await expect(caller.archiveBatch({ chatIds: ["c2", "main"] })).rejects.toThrow()
    expect(archivedAt("c2")).toBeNull()
    expect(archivedAt("main")).toBeNull()
  })
})
