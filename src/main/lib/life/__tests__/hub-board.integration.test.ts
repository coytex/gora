/**
 * project_manager board against a real SQLite database (all migrations): the default board reader, the
 * visibility filter and the question flags. Electron-only like the other orchestrator integration tests.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ dir: "" }))

vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => [], fromId: () => null },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => "" },
}))

vi.mock("../../db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../db")>()
  const Database = (await import("better-sqlite3")).default
  const { drizzle } = await import("drizzle-orm/better-sqlite3")
  const { migrateDatabase, REPO_MIGRATIONS_DIR } = await import("../../db/migrate")
  const { registerSqliteFunctions } = await import("../../db/sqlite")
  const schema = await import("../../db/schema")
  let sqlite: InstanceType<typeof Database> | null = null
  let db: ReturnType<typeof drizzle<typeof schema>> | null = null
  const open = () => {
    if (db) return db
    sqlite = new Database(join(state.dir, "agents.db"))
    sqlite.pragma("foreign_keys = ON")
    registerSqliteFunctions(sqlite)
    db = drizzle(sqlite, { schema })
    migrateDatabase(db, REPO_MIGRATIONS_DIR)
    return db
  }
  return { ...actual, getDatabase: () => open(), getSqlite: () => { open(); return sqlite! }, isDatabaseOpen: () => Boolean(sqlite?.open) }
})

import { eq } from "drizzle-orm"
import { chats, getDatabase, projects, subChats } from "../../db"
import { createProjectTask, ensureProjectChat, updateTask } from "../../project-orchestrator/repository"
import { QuestionBroker } from "../../project-orchestrator/question-broker"
import { createHubProjectToolHandler, type HubProjectToolDependencies } from "../hub-project-tools"
import { installRuntime } from "../../../runtime"
import { createTestRuntime } from "../../../runtime/testing"

let seq = 0
async function fakeCreateWorkspace(input: any, context: any) {
  const db = getDatabase()
  const existing = db.select().from(chats).where(eq(chats.id, context.workspaceId)).get()
  if (existing) return { ...existing, subChats: db.select().from(subChats).where(eq(subChats.chatId, existing.id)).all() }
  const chat = db.insert(chats).values({ id: context.workspaceId, name: input.name, projectId: input.projectId, kind: "workspace", worktreePath: state.dir }).returning().get()
  const sub = db.insert(subChats).values({ chatId: chat.id, mode: input.mode, messages: JSON.stringify([{ id: "m1", role: "user", parts: [{ type: "text", text: input.initialMessage }] }]) }).returning().get()
  return { ...chat, subChats: [sub] } as any
}
async function makeTask(orchestratorChatId: string, title: string) {
  seq += 1
  const { task } = await createProjectTask({
    orchestratorChatId, title, brief: { objective: title, inputFiles: [], constraints: [], successCriteria: [] },
    provider: "claude-code", idempotencyKey: `board-${seq}`,
  } as any, { createWorkspace: fakeCreateWorkspace as any })
  return task
}

beforeAll(() => {
  if (!process.versions.electron) return
  state.dir = mkdtempSync(join(tmpdir(), "gora-board-"))
  installRuntime(createTestRuntime({ profileRoot: state.dir }))
})
afterAll(() => { if (state.dir) rmSync(state.dir, { recursive: true, force: true }) })

describe.skipIf(!process.versions.electron)("project_manager board on a real database", () => {
  it("returns open and fresh tasks of visible projects with their open questions, and nothing of hidden ones", async () => {
    const db = getDatabase()
    const visible = db.insert(projects).values({ name: "Visible", path: state.dir }).returning().get()
    const hidden = db.insert(projects).values({ name: "Hidden", path: join(state.dir, "hidden") }).returning().get()
    const visibleChat = ensureProjectChat(visible.id, { provider: "codex", model: null }).chat.id
    const hiddenChat = ensureProjectChat(hidden.id, { provider: "codex", model: null }).chat.id
    const running = await makeTask(visibleChat, "Running one")
    const old = await makeTask(visibleChat, "Old finished")
    const fresh = await makeTask(visibleChat, "Fresh finished")
    const secret = await makeTask(hiddenChat, "Secret")
    updateTask(running.id, { status: "running" } as any)
    updateTask(old.id, { status: "done", finishedAt: new Date(Date.now() - 48 * 3_600_000) } as any)
    updateTask(fresh.id, { status: "done", finishedAt: new Date(Date.now() - 3_600_000) } as any)
    updateTask(secret.id, { status: "running" } as any)
    const broker = new QuestionBroker({ now: () => Date.now(), mainDeadlineMs: () => 600_000 })
    broker.bind({ enqueueForMain: () => {}, sendToTask: async () => {}, taskChanged: () => {}, postStatus: () => {} })
    broker.open({ taskId: running.id, source: "ask_user", toolUseId: "tu-board", questions: [{ question: "Use vitest or jest?", header: "Q", options: [] }] } as any)
    broker.open({ taskId: secret.id, source: "ask_user", toolUseId: "tu-hidden", questions: [{ question: "Hidden question", header: "Q", options: [] }] } as any)

    const deps = { isHub: async () => true, projects: async () => [{ id: visible.id, name: "Visible", path: state.dir, projectChatId: visibleChat }] } as unknown as HubProjectToolDependencies
    const result = JSON.parse((await createHubProjectToolHandler("hub", deps)({ action: "board" })).content[0].text)
    const titles = result.tasks.map((row: { title: string }) => row.title)
    expect(titles).toEqual(expect.arrayContaining(["Running one", "Fresh finished"]))
    expect(titles).not.toContain("Old finished")
    expect(titles).not.toContain("Secret")
    expect(result.questions).toHaveLength(1)
    expect(result.questions[0]).toMatchObject({ projectId: visible.id, forOwner: false, preview: "Use vitest or jest?" })
    expect(JSON.stringify(result)).not.toContain("Hidden")
  })
})
