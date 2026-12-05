/**
 * Demo mode (GORA_DEMO=1): orchestrator startup never starts a seeded task.
 * Seeded running / stalled / queued tasks keep their status (running stays
 * displayed as running), no turn starts, no stall watcher or model audit runs,
 * and the orchestrator never reacts on its own. With the flag off the same
 * seed is recovered and resumed as before. Real SQLite (all migrations), fake
 * engine; better-sqlite3 is built for Electron, so run it through `npm test`.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ dir: "" }))
const audit = vi.hoisted(() => ({ markTasksWithUnavailableModels: vi.fn(async () => ({ marked: [] })) }))

vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => [], fromId: () => null },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => "" },
}))

vi.mock("../model-audit", () => audit)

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
  return {
    ...actual,
    getDatabase: () => open(),
    getSqlite: () => {
      open()
      return sqlite!
    },
    isDatabaseOpen: () => Boolean(sqlite?.open),
  }
})

import { eq } from "drizzle-orm"
import { chats, getDatabase, projects, subChats } from "../../db"
import { createProjectTask, ensureProjectChat, getTask, updateTask } from "../repository"
import { getTaskExecutionView } from "../execution-view"
import { ProjectTaskRunner, type EngineTurnHandle, type EngineTurnInput } from "../runner"
import { installRuntime } from "../../../runtime"
import { createTestRuntime } from "../../../runtime/testing"
import type { ProjectTaskStatus } from "../../db/schema"
import { registerHeadroomSource } from "../concurrency"

// The usage-limits runtime is up by the time a restart pass runs: scheduling does not wait for its readings.
registerHeadroomSource(async () => new Map())

vi.setConfig({ testTimeout: 30_000 })

let orchestratorChatId = ""
const seeded: Record<"running" | "stalled" | "queued", string> = { running: "", stalled: "", queued: "" }

async function fakeCreateWorkspace(input: any, context: any) {
  const db = getDatabase()
  const chat = db.insert(chats)
    .values({ id: context.workspaceId, name: input.name, projectId: input.projectId, kind: "workspace", worktreePath: state.dir })
    .returning().get()
  const sub = db.insert(subChats)
    .values({ chatId: chat.id, mode: input.mode, messages: JSON.stringify([{ id: "m1", role: "user", parts: [{ type: "text", text: input.initialMessage }] }]) })
    .returning().get()
  return { ...chat, subChats: [sub] } as any
}

function fakeEngine() {
  const startTurn = vi.fn(async (_input: EngineTurnInput): Promise<EngineTurnHandle> => ({
    done: Promise.resolve({ failed: false, errorText: null }),
    cancel: () => {},
  }))
  return startTurn
}

const statusOf = (id: string) => getTask(id)?.status as ProjectTaskStatus | undefined
const settle = () => new Promise((resolve) => setTimeout(resolve, 100))

beforeAll(async () => {
  if (!process.versions.electron) return
  state.dir = mkdtempSync(join(tmpdir(), "gora-orchestrator-demo-"))
  installRuntime(createTestRuntime({ profileRoot: state.dir }))
  const db = getDatabase()
  const projectId = db.insert(projects).values({ name: "Demo", path: state.dir }).returning().get().id
  orchestratorChatId = ensureProjectChat(projectId, { provider: "codex", model: "gpt-5.3-codex/high" }).chat.id
  for (const status of ["running", "stalled", "queued"] as const) {
    const { task } = await createProjectTask({
      orchestratorChatId,
      title: `Seeded ${status}`,
      brief: { objective: `A seeded ${status} task`, inputFiles: [], constraints: [], successCriteria: [] },
      provider: "codex",
      idempotencyKey: `seeded-${status}`,
    }, { createWorkspace: fakeCreateWorkspace as any })
    updateTask(task.id, { status, startedAt: status === "queued" ? undefined : new Date() })
    seeded[status] = task.id
  }
})

afterAll(() => {
  if (!state.dir) return
  rmSync(state.dir, { recursive: true, force: true })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe.skipIf(!process.versions.electron)("project orchestrator in demo mode (real SQLite)", () => {
  it("demo: startup starts no seeded task, keeps every status and starts no timer", async () => {
    vi.stubEnv("GORA_DEMO", "1")
    const intervals = vi.spyOn(globalThis, "setInterval")
    const startTurn = fakeEngine()
    const loadCatalog = vi.fn(async () => ({ providers: [] }))
    const runner = new ProjectTaskRunner({ startTurn, isStreaming: async () => false, loadCatalog: loadCatalog as any })
    runner.start()
    await settle()
    expect(startTurn).not.toHaveBeenCalled()
    expect(loadCatalog).not.toHaveBeenCalled()
    expect(intervals).not.toHaveBeenCalled()
    expect(statusOf(seeded.running)).toBe("running")
    expect(statusOf(seeded.stalled)).toBe("stalled")
    expect(statusOf(seeded.queued)).toBe("queued")
    expect(getTaskExecutionView(getTask(seeded.running)!).status).toBe("running")

    // Nothing later pumps the queue or wakes the orchestrator either.
    runner.enqueue(seeded.queued)
    runner.notifyOrchestrator(orchestratorChatId, "[Task update] seeded")
    runner.onReportSubmitted(seeded.running)
    await settle()
    expect(startTurn).not.toHaveBeenCalled()
    expect(statusOf(seeded.queued)).toBe("queued")
    expect(statusOf(seeded.running)).toBe("running")
    const sub = getDatabase().select().from(subChats).where(eq(subChats.chatId, getTask(seeded.running)!.taskChatId)).get()
    expect(sub?.streamId ?? null).toBeNull()
    runner.stop()
  })

  it("demo: startProjectOrchestrator skips the model audit and resumes nothing", async () => {
    vi.stubEnv("GORA_DEMO", "1")
    const intervals = vi.spyOn(globalThis, "setInterval")
    const { startProjectOrchestrator } = await import("../index")
    startProjectOrchestrator()
    await settle()
    expect(audit.markTasksWithUnavailableModels).not.toHaveBeenCalled()
    expect(intervals).not.toHaveBeenCalled()
    expect(statusOf(seeded.running)).toBe("running")
    expect(statusOf(seeded.stalled)).toBe("stalled")
    expect(statusOf(seeded.queued)).toBe("queued")
    const { projectTaskRunner } = await import("../runner")
    expect(projectTaskRunner.activeHeadlessSubChats()).toEqual([])
    projectTaskRunner.stop()
  })

  it("flag off: the same seed is recovered and resumed (existing behaviour)", async () => {
    vi.stubEnv("GORA_DEMO", "")
    const startTurn = fakeEngine()
    const loadCatalog = vi.fn(async () => { throw new Error("offline catalog") })
    const runner = new ProjectTaskRunner({ startTurn, isStreaming: async () => false, loadCatalog: loadCatalog as any })
    runner.start()
    const taskChats = [seeded.running, seeded.stalled, seeded.queued].map((id) => getTask(id)!.taskChatId)
    await vi.waitFor(() => {
      const started = new Set(startTurn.mock.calls.map(([input]) => input.chatId))
      expect(taskChats.every((chatId) => started.has(chatId))).toBe(true)
    }, { timeout: 4_000 })
    runner.stop()
  })
})
