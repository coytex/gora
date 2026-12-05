/**
 * End-to-end orchestration flow against a real SQLite database (all drizzle
 * migrations applied) with a fake engine. better-sqlite3 is built for
 * Electron, so run this file with Electron's Node:
 *
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs \
 *     run src/main/lib/project-orchestrator/__tests__/runner.integration.test.ts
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
import {
  createProjectTask,
  ensureProjectChat,
  getTask,
  updateTask,
} from "../repository"
import {
  ProjectTaskRunner,
  type EngineTurnHandle,
  type EngineTurnInput,
} from "../runner"
import { TASK_UPDATE_PREFIX } from "../brief"
import { installRuntime } from "../../../runtime"
import { createTestRuntime } from "../../../runtime/testing"
import type { ProjectTaskStatus } from "../../db/schema"

let projectId = ""
let orchestratorChatId = ""

/** Stand-in for createWorkspaceChat: no git, no windows. */
async function fakeCreateWorkspace(input: any, context: any) {
  const db = getDatabase()
  const existing = db.select().from(chats).where(eq(chats.id, context.workspaceId)).get()
  if (existing) {
    const subs = db.select().from(subChats).where(eq(subChats.chatId, existing.id)).all()
    return { ...existing, subChats: subs }
  }
  const chat = db
    .insert(chats)
    .values({ id: context.workspaceId, name: input.name, projectId: input.projectId, kind: "workspace", worktreePath: state.dir })
    .returning()
    .get()
  const sub = db
    .insert(subChats)
    .values({
      chatId: chat.id,
      mode: input.mode,
      messages: JSON.stringify([{ id: "m1", role: "user", parts: [{ type: "text", text: input.initialMessage }] }]),
    })
    .returning()
    .get()
  return { ...chat, subChats: [sub] } as any
}

function appendAssistant(subChatId: string, text: string) {
  const db = getDatabase()
  const row = db.select().from(subChats).where(eq(subChats.id, subChatId)).get()!
  const messages = JSON.parse(row.messages)
  messages.push({ id: crypto.randomUUID(), role: "assistant", parts: [{ type: "text", text }] })
  db.update(subChats).set({ messages: JSON.stringify(messages) }).where(eq(subChats.id, subChatId)).run()
}

type FakeBehavior = (input: EngineTurnInput, signal: AbortSignal) => Promise<{ failed: boolean; errorText: string | null }>

function fakeEngine(behaviors: { task: FakeBehavior; orchestrator: FakeBehavior }) {
  const orchestratorPrompts: string[] = []
  const orchestratorOrigins: unknown[] = []
  const startTurn = async (input: EngineTurnInput): Promise<EngineTurnHandle> => {
    const controller = new AbortController()
    const isOrchestrator = input.chatId === orchestratorChatId
    if (isOrchestrator) {
      orchestratorPrompts.push(input.prompt)
      orchestratorOrigins.push(input.origin)
    }
    const done = (isOrchestrator ? behaviors.orchestrator : behaviors.task)(input, controller.signal)
    return {
      done,
      cancel: () => controller.abort(),
    }
  }
  return { startTurn, orchestratorPrompts, orchestratorOrigins }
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

const statusOf = (id: string) => getTask(id)?.status as ProjectTaskStatus | undefined

beforeAll(() => {
  if (!process.versions.electron) return
  state.dir = mkdtempSync(join(tmpdir(), "gora-orchestrator-"))
  installRuntime(createTestRuntime({ profileRoot: state.dir }))
  const db = getDatabase()
  projectId = db.insert(projects).values({ name: "Demo", path: state.dir }).returning().get().id
  orchestratorChatId = ensureProjectChat(projectId, { provider: "codex", model: "gpt-5.3-codex/high" }).chat.id
})

afterAll(() => {
  if (!state.dir) return
  rmSync(state.dir, { recursive: true, force: true })
})

// better-sqlite3 is compiled for Electron; plain Node runs skip this suite.
describe.skipIf(!process.versions.electron)("project orchestrator runner (fake engine, real SQLite)", () => {
  it("keeps one project chat per project", () => {
    const again = ensureProjectChat(projectId)
    expect(again.chat.id).toBe(orchestratorChatId)
    expect(again.created).toBe(false)
    expect(again.subChat.provider).toBe("codex")
  })

  it("runs a task in the background, records the report and wakes the orchestrator", async () => {
    const { startTurn, orchestratorPrompts, orchestratorOrigins } = fakeEngine({
      task: async (input) => {
        appendAssistant(input.subChatId, "Implemented add() tests.")
        const { getTaskByChat } = await import("../repository")
        const task = getTaskByChat(input.chatId)!
        updateTask(task.id, {
          report: { status: "completed", summary: "Added tests", filesChanged: ["math.test.js"], tests: [], nextSteps: ["Review the tests"] },
        })
        return { failed: false, errorText: null }
      },
      orchestrator: async (input) => {
        appendAssistant(input.subChatId, "Noted.")
        return { failed: false, errorText: null }
      },
    })
    const runner = new ProjectTaskRunner({ startTurn, coalesceMs: 0, isStreaming: async () => false })
    const { task, created } = await createProjectTask(
      {
        orchestratorChatId,
        title: "Add tests",
        brief: { objective: "Add tests for add()", inputFiles: ["math.js"], constraints: [], successCriteria: [] },
        scopePaths: ["tests"],
        provider: "kimi",
        idempotencyKey: "add-tests",
      },
      { createWorkspace: fakeCreateWorkspace as any },
    )
    expect(created).toBe(true)
    expect(task.status).toBe("queued")
    const taskChat = getDatabase().select().from(chats).where(eq(chats.id, task.taskChatId)).get()!
    expect(taskChat.parentChatId).toBe(orchestratorChatId)

    runner.enqueue(task.id)
    const done = await waitFor(() => getTask(task.id)!, (t) => t.status === "done")
    expect(done.report?.summary).toBe("Added tests")
    expect(done.report?.generated).toBeFalsy()

    await waitFor(() => orchestratorPrompts.length, (n) => n >= 1)
    expect(orchestratorPrompts[0]!.startsWith(TASK_UPDATE_PREFIX)).toBe(true)
    expect(orchestratorPrompts[0]).toContain("Add tests")
    expect(orchestratorPrompts[0]).toContain("kimi")
    // The same turn carries the structured marker, so the chat shows a report row, not an owner bubble.
    expect(orchestratorOrigins[0]).toMatchObject({ kind: "agent", from: "Add tests", status: "done" })

    // Same idempotency key returns the existing task, no second workspace.
    const retry = await createProjectTask(
      {
        orchestratorChatId,
        title: "Add tests",
        brief: { objective: "Add tests for add()", inputFiles: [], constraints: [], successCriteria: [] },
        provider: "kimi",
        idempotencyKey: "add-tests",
      },
      { createWorkspace: fakeCreateWorkspace as any },
    )
    expect(retry.created).toBe(false)
    expect(retry.task.id).toBe(task.id)
  })

  it("builds a fallback report when the agent does not submit one", async () => {
    const { startTurn } = fakeEngine({
      task: async (input) => {
        appendAssistant(input.subChatId, "I refactored the helper.")
        return { failed: false, errorText: null }
      },
      orchestrator: async () => ({ failed: false, errorText: null }),
    })
    const runner = new ProjectTaskRunner({ startTurn, coalesceMs: 0, isStreaming: async () => false })
    const { task, scopeWarnings } = await createProjectTask(
      {
        orchestratorChatId,
        title: "Refactor helper",
        brief: { objective: "Refactor", inputFiles: [], constraints: [], successCriteria: [] },
        scopePaths: ["tests/unit"],
        provider: "codex",
        idempotencyKey: "refactor",
      },
      { createWorkspace: fakeCreateWorkspace as any },
    )
    expect(scopeWarnings).toEqual([])
    runner.enqueue(task.id)
    // No task_report and no change of its own (rt #1): the task is parked for the main agent, never called done.
    const finished = await waitFor(() => getTask(task.id)!, (t) => t.status === "done" || t.status === "failed" || t.status === "needs_input")
    expect(finished.status).toBe("needs_input")
    expect(finished.report?.generated).toBe(true)
    expect(finished.report?.summary).toContain("refactored the helper")
    expect(finished.lastError).toBeTruthy()
  })

  it("marks blocked reports as needing input and failures as failed", async () => {
    const { startTurn } = fakeEngine({
      task: async (input) => {
        const { getTaskByChat } = await import("../repository")
        const t = getTaskByChat(input.chatId)!
        if (t.title === "Needs a key") {
          updateTask(t.id, {
            report: { status: "blocked", summary: "Need an API key", filesChanged: [], tests: [], nextSteps: [] },
          })
          return { failed: false, errorText: null }
        }
        return { failed: true, errorText: "Provider crashed" }
      },
      orchestrator: async () => ({ failed: false, errorText: null }),
    })
    const runner = new ProjectTaskRunner({ startTurn, coalesceMs: 0, isStreaming: async () => false })
    const make = (title: string, key: string) =>
      createProjectTask(
        {
          orchestratorChatId,
          title,
          brief: { objective: title, inputFiles: [], constraints: [], successCriteria: [] },
          provider: "claude-code",
          idempotencyKey: key,
        },
        { createWorkspace: fakeCreateWorkspace as any },
      )
    const blocked = (await make("Needs a key", "needs-key")).task
    const crashing = (await make("Crashes", "crashes")).task
    runner.enqueue(blocked.id)
    runner.enqueue(crashing.id)
    await waitFor(() => statusOf(blocked.id), (s) => s === "needs_input")
    const failed = await waitFor(() => getTask(crashing.id)!, (t) => t.status === "failed")
    expect(failed.lastError).toBe("Provider crashed")
  })

  it("cancels a running task", async () => {
    const { startTurn } = fakeEngine({
      task: (_input, signal) =>
        new Promise((resolveTurn) => {
          signal.addEventListener("abort", () => resolveTurn({ failed: true, errorText: "Cancelled" }))
        }),
      orchestrator: async () => ({ failed: false, errorText: null }),
    })
    const runner = new ProjectTaskRunner({ startTurn, coalesceMs: 0, isStreaming: async () => false })
    const { task } = await createProjectTask(
      {
        orchestratorChatId,
        title: "Long job",
        brief: { objective: "Long job", inputFiles: [], constraints: [], successCriteria: [] },
        scopePaths: ["tests"],
        provider: "cursor",
        idempotencyKey: "long-job",
      },
      { createWorkspace: fakeCreateWorkspace as any },
    )
    runner.enqueue(task.id)
    await waitFor(() => statusOf(task.id), (s) => s === "running")
    await runner.cancelTask(task.id)
    await waitFor(() => statusOf(task.id), (s) => s === "cancelled")
    // Give the finished turn a moment; it must not flip back to done/failed.
    await new Promise((r) => setTimeout(r, 100))
    expect(statusOf(task.id)).toBe("cancelled")
  })

  it("warns about overlapping scopes with active tasks", async () => {
    const { startTurn } = fakeEngine({
      task: (_i, signal) => new Promise((r) => signal.addEventListener("abort", () => r({ failed: true, errorText: "x" }))),
      orchestrator: async () => ({ failed: false, errorText: null }),
    })
    const runner = new ProjectTaskRunner({ startTurn, coalesceMs: 0, isStreaming: async () => false })
    const first = await createProjectTask(
      {
        orchestratorChatId,
        title: "UI A",
        brief: { objective: "a", inputFiles: [], constraints: [], successCriteria: [] },
        scopePaths: ["src/ui"],
        provider: "codex",
        idempotencyKey: "ui-a",
      },
      { createWorkspace: fakeCreateWorkspace as any },
    )
    runner.enqueue(first.task.id)
    await waitFor(() => statusOf(first.task.id), (s) => s === "running")
    const second = await createProjectTask(
      {
        orchestratorChatId,
        title: "UI B",
        brief: { objective: "b", inputFiles: [], constraints: [], successCriteria: [] },
        scopePaths: ["src/ui/button.tsx"],
        provider: "codex",
        idempotencyKey: "ui-b",
      },
      { createWorkspace: fakeCreateWorkspace as any },
    )
    expect(second.scopeWarnings.map((w) => w.taskId)).toContain(first.task.id)
    await runner.cancelProject(orchestratorChatId)
    expect(statusOf(first.task.id)).toBe("cancelled")
    expect(statusOf(second.task.id)).toBe("cancelled")
  })
})
