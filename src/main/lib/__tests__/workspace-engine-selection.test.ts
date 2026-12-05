import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../db/migrate"
import * as schema from "../db/schema"
import { createLocalRendererContext } from "../trpc"
const current = vi.hoisted(() => ({ database: null as any, sqlite: null as any }))
vi.mock("../db", async importOriginal => ({ ...await importOriginal<any>(), getDatabase: () => current.database, getSqlite: () => current.sqlite }))
vi.mock("../analytics", () => ({ trackWorkspaceCreated: vi.fn(), trackWorkspaceArchived: vi.fn(), trackChatStarted: vi.fn(), trackMessageSent: vi.fn() }))
import { createWorkspaceChat } from "../workspace-creation"
import { chatsRouter } from "../trpc/routers/chats"

describe("persisted engine choice before the first prompt", () => {
  beforeEach(() => {
    current.sqlite = new Database(":memory:")
    current.database = drizzle(current.sqlite, { schema })
    migrateDatabase(current.database, REPO_MIGRATIONS_DIR)
    current.database.insert(schema.projects).values({ id: "fixture-project", name: "Fixture", path: "/fixture/project" }).run()
  })
  afterEach(() => { current.sqlite.close(); current.database = null; current.sqlite = null })
  it("persists an empty workspace's exact provider/model without seeding a prompt", async () => {
    const workspace = await createWorkspaceChat({ projectId: "fixture-project", name: "Private fixture", provider: "codex", model: "opaque-model[high]", useWorktree: false, mode: "agent" }, {}, {
      database: current.database, sqlite: current.sqlite, validateProjectPath: async () => {}, validateProvider: async () => {},
      broadcastChanged: () => {}, recordActivity: () => ({}) as any,
    })
    expect(workspace.subChats[0]).toMatchObject({ provider: "codex", model: "opaque-model[high]", messages: "[]" })
    expect(current.sqlite.prepare("SELECT provider,model,messages FROM sub_chats WHERE id=?").get(workspace.subChats[0].id)).toEqual({ provider: "codex", model: "opaque-model[high]", messages: "[]" })
  })
  it("persists an empty additional sub-chat's exact provider/model", async () => {
    current.database.insert(schema.chats).values({ id: "fixture-chat", projectId: "fixture-project", name: "Fixture" }).run()
    const caller = chatsRouter.createCaller(createLocalRendererContext({ windowId: 1, getWindow: () => null }))
    const created = await caller.createSubChat({ chatId: "fixture-chat", provider: "codex", model: "another-opaque-model", mode: "agent" })
    expect(created).toMatchObject({ provider: "codex", model: "another-opaque-model", messages: "[]" })
  })
})
