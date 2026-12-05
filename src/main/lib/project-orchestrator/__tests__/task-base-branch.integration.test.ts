/** `project_tasks create` with a baseBranch: the task worktree starts from that local branch (real SQLite, fake workspace). */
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

import { chats, getDatabase, projects, subChats } from "../../db"
import { createProjectTask, ensureProjectChat } from "../repository"
import { applyBatchDefaults } from "../tools"
import { installRuntime } from "../../../runtime"
import { createTestRuntime } from "../../../runtime/testing"

let projectId = ""
let orchestratorChatId = ""
const seen: any[] = []

async function fakeCreateWorkspace(input: any, context: any) {
  seen.push(input)
  const db = getDatabase()
  const chat = db.insert(chats).values({ id: context.workspaceId, name: input.name, projectId: input.projectId, kind: "workspace", worktreePath: state.dir }).returning().get()
  const sub = db.insert(subChats).values({ chatId: chat.id, mode: input.mode, messages: "[]" }).returning().get()
  return { ...chat, subChats: [sub] } as any
}

beforeAll(() => {
  if (!process.versions.electron) return
  state.dir = mkdtempSync(join(tmpdir(), "gora-basebranch-"))
  installRuntime(createTestRuntime({ profileRoot: state.dir }))
  projectId = getDatabase().insert(projects).values({ name: "Shop", path: state.dir }).returning().get().id
  orchestratorChatId = ensureProjectChat(projectId, { provider: "codex", model: "gpt-5.3-codex/high" }).chat.id
})
afterAll(() => { if (state.dir) rmSync(state.dir, { recursive: true, force: true }) })

const make = (key: string, extra: Record<string, unknown> = {}) => createProjectTask({
  orchestratorChatId, title: key, brief: { objective: key, inputFiles: [], constraints: [], successCriteria: [] },
  provider: "kimi" as any, idempotencyKey: key, ...extra,
}, { createWorkspace: fakeCreateWorkspace as any })

describe.skipIf(!process.versions.electron)("a task on another branch", () => {
  it("passes the branch to the worktree as a local base", async () => {
    await make("on-design", { baseBranch: "design" })
    expect(seen.at(-1)).toMatchObject({ useWorktree: true, baseBranch: "design", branchType: "local" })
  })
  it("passes a chosen branch name to the workspace", async () => {
    await make("named", { branchName: "feat/design-contract" })
    expect(seen.at(-1).branchName).toBe("feat/design-contract")
    await make("unnamed")
    expect(seen.at(-1).branchName).toBeUndefined()
  })
  it("without a branch the worktree takes the default", async () => {
    await make("plain")
    expect(seen.at(-1).baseBranch).toBeUndefined()
    expect(seen.at(-1).branchType).toBeUndefined()
  })
})

describe("baseBranch in a batch create", () => {
  it("the shared branch is the default of every task, a task's own wins", () => {
    const out = applyBatchDefaults([{ title: "a", objective: "a" }, { title: "b", objective: "b", baseBranch: "other" }] as any, { baseBranch: "design" })
    expect(out.map((s) => s.baseBranch)).toEqual(["design", "other"])
  })
})
