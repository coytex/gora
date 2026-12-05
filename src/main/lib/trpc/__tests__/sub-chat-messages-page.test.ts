/**
 * Paged transcript reads for long chats (Gora Mobile loads the newest page,
 * then older pages on scroll-up). SQLite: run under Electron's Node.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

describe.skipIf(!process.versions.electron)("chats.getSubChatMessagesPage", () => {
  let profileRoot: string
  let db: typeof import("../../db")
  let caller: any

  beforeAll(async () => {
    profileRoot = mkdtempSync(join(tmpdir(), "gora-msg-page-"))
    const { installRuntime } = await import("../../../runtime")
    const { createTestRuntime } = await import("../../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot }))
    db = await import("../../db")
    db.initDatabase()
    const now = new Date()
    db.getDatabase().insert(db.projects).values({ id: "p", name: "P", path: "/tmp/p", createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.chats).values({ id: "c", name: "C", projectId: "p", createdAt: now, updatedAt: now }).run()
    const messages = Array.from({ length: 95 }, (_, i) => ({ id: `m${i}`, role: i % 2 ? "assistant" : "user", parts: [{ type: "text", text: `t${i}` }] }))
    db.getDatabase().insert(db.subChats).values({ id: "s", name: "S", chatId: "c", messages: JSON.stringify(messages), createdAt: now, updatedAt: now }).run()
    const { chatsRouter } = await import("../routers/chats")
    const { createHeadlessContext } = await import("../index")
    caller = chatsRouter.createCaller(createHeadlessContext("test"))
  })

  afterAll(() => {
    db.closeDatabase()
    rmSync(profileRoot, { recursive: true, force: true })
  })

  it("returns the newest page, then older pages down to the start", async () => {
    const first = await caller.getSubChatMessagesPage({ id: "s", limit: 40 })
    expect(first).toMatchObject({ start: 55, total: 95, hasMore: true })
    expect(first.messages.map((m: any) => m.id)[0]).toBe("m55")
    expect(first.messages.at(-1).id).toBe("m94")
    const second = await caller.getSubChatMessagesPage({ id: "s", before: first.start, limit: 40 })
    expect(second).toMatchObject({ start: 15, hasMore: true })
    const last = await caller.getSubChatMessagesPage({ id: "s", before: second.start, limit: 40 })
    expect(last).toMatchObject({ start: 0, hasMore: false })
    expect(last.messages).toHaveLength(15)
    expect(await caller.getSubChatMessagesPage({ id: "missing" })).toBeNull()
  })

  it("getSubChat can skip the transcript", async () => {
    const light = await caller.getSubChat({ id: "s", includeMessages: false })
    expect(light.messages).toBe("[]")
    expect(light.chat.project.id).toBe("p")
    const full = await caller.getSubChat({ id: "s" })
    expect(JSON.parse(full.messages)).toHaveLength(95)
  })
})
