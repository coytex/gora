/**
 * The Hub and its projects against a real SQLite database with a fake engine: a task the Hub created reports to the Hub, and
 * a request the Hub delegates reaches the project's main agent and its answer returns to the Hub. better-sqlite3 is built for
 * Electron, so run this file with Electron's Node:
 *
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs \
 *     run src/main/lib/project-orchestrator/__tests__/hub-link.integration.test.ts
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ dir: "" }))

vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => [], fromId: () => null },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: () => Buffer.alloc(0),
    decryptString: () => "",
  },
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
import { createProjectTask, ensureProjectChat, getOrchestratorSubChat, getTask, updateTask } from "../repository"
import { ProjectTaskRunner, type EngineTurnHandle, type EngineTurnInput } from "../runner"
import { HUB_DELEGATION_PREFIX, hubNotices } from "../hub-link"
import { installRuntime } from "../../../runtime"
import { createTestRuntime } from "../../../runtime/testing"

let projectId = ""
let orchestratorChatId = ""
let hubSubChatId = ""

async function fakeCreateWorkspace(input: any, context: any) {
  const db = getDatabase()
  const chat = db.insert(chats).values({ id: context.workspaceId, name: input.name, projectId: input.projectId, kind: "workspace", worktreePath: state.dir }).returning().get()
  const sub = db.insert(subChats).values({ chatId: chat.id, mode: input.mode, messages: "[]" }).returning().get()
  return { ...chat, subChats: [sub] } as any
}

function appendAssistant(subChatId: string, text: string) {
  const db = getDatabase()
  const row = db.select().from(subChats).where(eq(subChats.id, subChatId)).get()!
  const messages = JSON.parse(row.messages)
  messages.push({ id: crypto.randomUUID(), role: "assistant", parts: [{ type: "text", text }] })
  db.update(subChats).set({ messages: JSON.stringify(messages) }).where(eq(subChats.id, subChatId)).run()
}

async function waitFor<T>(read: () => T, ok: (v: T) => boolean, timeoutMs = 5_000): Promise<T> {
  const start = Date.now()
  for (;;) {
    const value = read()
    if (ok(value)) return value
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out; last value: ${JSON.stringify(value)}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}

beforeAll(() => {
  if (!process.versions.electron) return
  state.dir = mkdtempSync(join(tmpdir(), "gora-hub-link-"))
  installRuntime(createTestRuntime({ profileRoot: state.dir }))
  const db = getDatabase()
  projectId = db.insert(projects).values({ name: "Demo", path: state.dir }).returning().get().id
  orchestratorChatId = ensureProjectChat(projectId, { provider: "claude-code", model: "opus" }).chat.id
  const hub = db.insert(chats).values({ name: "Hub", projectId, kind: "hub" }).returning().get()
  hubSubChatId = db.insert(subChats).values({ chatId: hub.id, mode: "agent", messages: "[]" }).returning().get().id
})

afterAll(() => {
  if (state.dir) rmSync(state.dir, { recursive: true, force: true })
})

const make = (title: string, key: string, createdBySubChatId: string | null) =>
  createProjectTask(
    { orchestratorChatId, title, brief: { objective: title, inputFiles: [], constraints: [], successCriteria: [] }, provider: "claude-code", idempotencyKey: key, createdBySubChatId },
    { createWorkspace: fakeCreateWorkspace as any },
  )

describe.skipIf(!process.versions.electron)("the Hub and its projects (fake engine, real SQLite)", () => {
  it("a failed task the Hub created is reported to the Hub, and the project's main chat is not told about it", async () => {
    const notify = vi.spyOn(hubNotices, "notify").mockImplementation((input) => ({ id: "n", createdAt: 0, dedupeKey: input.dedupeKey ?? null, subChatId: input.subChatId ?? null, ...input }) as any)
    const prompts: string[] = []
    const startTurn = async (input: EngineTurnInput): Promise<EngineTurnHandle> => {
      if (input.chatId === orchestratorChatId) prompts.push(input.prompt)
      return { done: Promise.resolve({ failed: input.chatId !== orchestratorChatId, errorText: input.chatId !== orchestratorChatId ? "Модель не ответила за 5 минут" : null }), cancel: () => {} }
    }
    const runner = new ProjectTaskRunner({ startTurn, coalesceMs: 0, isStreaming: async () => false })
    const { task } = await make("Обход интерфейса", "hub-made", hubSubChatId)
    runner.enqueue(task.id)
    await waitFor(() => getTask(task.id)!.status, (status) => status === "failed")
    await waitFor(() => notify.mock.calls.length, (n) => n >= 1)
    expect(notify.mock.calls[0]![0]).toMatchObject({ status: "failed", from: "Обход интерфейса", subChatId: hubSubChatId })
    expect(notify.mock.calls[0]![0].text).toContain("Модель не ответила за 5 минут")
    await new Promise((r) => setTimeout(r, 100))
    expect(prompts).toEqual([])
    notify.mockRestore()
  })

  it("a task the owner or the main agent created still reports to the project's main chat", async () => {
    const notify = vi.spyOn(hubNotices, "notify").mockImplementation(() => ({}) as any)
    const prompts: string[] = []
    const startTurn = async (input: EngineTurnInput): Promise<EngineTurnHandle> => {
      const isMain = input.chatId === orchestratorChatId
      if (isMain) prompts.push(input.prompt)
      return { done: Promise.resolve({ failed: !isMain, errorText: isMain ? null : "boom" }), cancel: () => {} }
    }
    const runner = new ProjectTaskRunner({ startTurn, coalesceMs: 0, isStreaming: async () => false })
    const { task } = await make("Обычная задача", "main-made", null)
    runner.enqueue(task.id)
    await waitFor(() => prompts.length, (n) => n >= 1)
    expect(prompts[0]).toContain("Обычная задача")
    expect(notify).not.toHaveBeenCalled()
    notify.mockRestore()
  })

  it("a delegation reaches the main agent as the owner's request through the Hub, and its closing answer goes back to the Hub", async () => {
    const notify = vi.spyOn(hubNotices, "notify").mockImplementation(() => ({}) as any)
    const turns: EngineTurnInput[] = []
    const startTurn = async (input: EngineTurnInput): Promise<EngineTurnHandle> => {
      turns.push(input)
      appendAssistant(input.subChatId, "Разбил на три задачи Sonnet, запустил.")
      return { done: Promise.resolve({ failed: false, errorText: null }), cancel: () => {} }
    }
    const runner = new ProjectTaskRunner({ startTurn, coalesceMs: 0, isStreaming: async () => false })
    const sent = runner.deliverFromHub(orchestratorChatId, { message: "Пройтись по интерфейсу и сделать мастер настройки", files: ["/srv/shots/1.png"], projectName: "Demo", hubSubChatId })
    expect(sent.deliveryId).toBeTruthy()
    await waitFor(() => notify.mock.calls.length, (n) => n >= 1)
    expect(turns).toHaveLength(1)
    expect(turns[0]!.prompt.startsWith(HUB_DELEGATION_PREFIX)).toBe(true)
    expect(turns[0]!.prompt).toContain("Пройтись по интерфейсу и сделать мастер настройки")
    expect(turns[0]!.prompt).toContain("/srv/shots/1.png")
    expect(turns[0]!.origin).toMatchObject({ kind: "agent", from: "Hub" })
    expect(turns[0]!.subChatId).toBe(getOrchestratorSubChat(orchestratorChatId)!.id)
    expect(notify.mock.calls[0]![0]).toMatchObject({ from: "Demo", status: "info", subChatId: hubSubChatId })
    expect(notify.mock.calls[0]![0].text).toContain("Разбил на три задачи Sonnet")
    notify.mockRestore()
  })

  it("a delegation waits for the owner's turn in the main chat and is delivered once it ends", async () => {
    const notify = vi.spyOn(hubNotices, "notify").mockImplementation(() => ({}) as any)
    let busy = true
    const turns: EngineTurnInput[] = []
    const startTurn = async (input: EngineTurnInput): Promise<EngineTurnHandle> => {
      turns.push(input)
      appendAssistant(input.subChatId, "Принял.")
      return { done: Promise.resolve({ failed: false, errorText: null }), cancel: () => {} }
    }
    const runner = new ProjectTaskRunner({ startTurn, coalesceMs: 0, busyRetryMs: 30, isStreaming: async () => busy })
    runner.deliverFromHub(orchestratorChatId, { message: "Второе поручение", projectName: "Demo", hubSubChatId })
    await new Promise((r) => setTimeout(r, 120))
    expect(turns).toHaveLength(0)
    busy = false
    await waitFor(() => turns.length, (n) => n >= 1)
    expect(turns[0]!.prompt).toContain("Второе поручение")
    await waitFor(() => notify.mock.calls.length, (n) => n >= 1)
    notify.mockRestore()
  })

  it("a failed main-agent turn is told to the Hub as a failure, not as an answer", async () => {
    const notify = vi.spyOn(hubNotices, "notify").mockImplementation(() => ({}) as any)
    const startTurn = async (): Promise<EngineTurnHandle> => ({ done: Promise.resolve({ failed: true, errorText: "engine crashed" }), cancel: () => {} })
    const runner = new ProjectTaskRunner({ startTurn, coalesceMs: 0, isStreaming: async () => false })
    runner.deliverFromHub(orchestratorChatId, { message: "Третье", projectName: "Demo", hubSubChatId })
    await waitFor(() => notify.mock.calls.length, (n) => n >= 1)
    expect(notify.mock.calls[0]![0]).toMatchObject({ status: "failed" })
    expect(notify.mock.calls[0]![0].text).toContain("engine crashed")
    notify.mockRestore()
  })
})
