/**
 * Task chats on durable runs: a turn in a project task chat is a
 * `project-task` run whoever starts it (runs.start, not only the runner),
 * every accepted turn records its engine on the task + sub-chat, and
 * `setTaskEngine` / `sendToTask({provider})` move a task to another model.
 * Run with Electron's Node (better-sqlite3 ABI):
 *
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs \
 *     run src/main/lib/runs/__tests__/task-run-target.test.ts
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { EngineTurn } from "../engine"
import type { RunOutcome } from "../registry"

const claudeSdk = vi.hoisted(() => ({ query: vi.fn() }))
const claudeAuth = vi.hoisted(() => ({ token: "fixture-active-gora-token" }))
vi.mock("../../claude/credentials", () => ({ getStoredClaudeOAuthToken: () => claudeAuth.token, hasStoredClaudeCredential: () => true }))
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: claudeSdk.query,
  tool: (name: string, description: string, inputSchema: unknown, execute: unknown) => ({ name, description, inputSchema, execute }),
  createSdkMcpServer: (options: unknown) => options,
}))

const availability = vi.hoisted(() => ({
  assertProviderAvailable: vi.fn(async (_provider: string) => {}),
  secrets: {
    customModel: null as unknown,
    codexApiKey: undefined as string | undefined,
    openRouterApiKey: undefined as string | undefined,
    openRouterModel: undefined as string | undefined,
    cursorApiKey: "cursor-test-key" as string | undefined,
  },
}))
vi.mock("../../provider-availability", () => ({
  assertProviderAvailable: availability.assertProviderAvailable,
  getProviderRuntimeSecrets: async () => ({ ...availability.secrets }),
  ProviderUnavailableError: class ProviderUnavailableError extends Error {},
}))

type Db = typeof import("../../db")
type EngineModule = typeof import("../engine")
type RunsRouterModule = typeof import("../../trpc/routers/runs")
type OrchestratorRouterModule = typeof import("../../trpc/routers/project-orchestrator")
type RunnerModule = typeof import("../../project-orchestrator/runner")
type TrpcModule = typeof import("../../trpc")
type RegistryModule = typeof import("../registry")
type ChatsRouterModule = typeof import("../../trpc/routers/chats")
type RepositoryModule = typeof import("../../project-orchestrator/repository")

const PROVIDERS = ["claude-code", "codex", "kimi"] as const

describe.skipIf(!process.versions.electron)("project task chats on durable runs", () => {
  let profileRoot: string
  let db: Db
  let engine: EngineModule
  let runsRouter: RunsRouterModule
  let orchestratorRouter: OrchestratorRouterModule
  let runner: RunnerModule
  let trpc: TrpcModule
  let registryModule: RegistryModule
  let chatsRouter: ChatsRouterModule
  let repository: RepositoryModule
  const mainSubChatId = "orchestrator-sub"
  const cwd = "/tmp/project-task-target"
  const taskChatId = "task-chat"
  const taskSubChatId = "task-sub"
  const plainChatId = "plain-chat"
  const plainSubChatId = "plain-sub"

  const sqlite = () => db.getSqlite()
  const rendererContext = () => trpc.createLocalRendererContext({ getWindow: () => null, windowId: 1 })
  const runTarget = (runId: string) =>
    (sqlite().prepare("SELECT target FROM runs WHERE id = ?").get(runId) as { target: string }).target
  const taskEngine = () =>
    sqlite().prepare("SELECT provider, model FROM project_tasks WHERE id = 'task-1'").get()
  const subChatEngine = (id = taskSubChatId) =>
    sqlite().prepare("SELECT provider, model FROM sub_chats WHERE id = ?").get(id)
  const completed = async (turn: EngineTurn): Promise<RunOutcome> => {
    turn.run.sink.emit({ type: "start" })
    return { status: "completed" }
  }
  const turn = (subChatId: string, chatId: string, runId: string, extra: Record<string, unknown> = {}) => ({
    subChatId, chatId, runId, prompt: `prompt ${runId}`, cwd, mode: "agent" as const, ...extra,
  })

  beforeAll(async () => {
    profileRoot = mkdtempSync(join(tmpdir(), "gora-task-target-"))
    const { installRuntime } = await import("../../../runtime")
    const { createTestRuntime } = await import("../../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot }))
    db = await import("../../db")
    db.initDatabase()
    registryModule = await import("../registry")
    engine = await import("../engine")
    trpc = await import("../../trpc")
    runsRouter = await import("../../trpc/routers/runs")
    orchestratorRouter = await import("../../trpc/routers/project-orchestrator")
    runner = await import("../../project-orchestrator/runner")
    chatsRouter = await import("../../trpc/routers/chats")
    repository = await import("../../project-orchestrator/repository")

    const now = new Date()
    const d = db.getDatabase()
    d.insert(db.projects).values({ id: "project-t", name: "P", path: cwd, createdAt: now, updatedAt: now }).run()
    d.insert(db.chats).values({ id: "orchestrator-chat", name: "P", projectId: "project-t", kind: "project", createdAt: now, updatedAt: now }).run()
    // A task chat is a plain workspace chat; only project_tasks marks it.
    d.insert(db.chats).values({ id: taskChatId, name: "T", projectId: "project-t", createdAt: now, updatedAt: now }).run()
    d.insert(db.chats).values({ id: plainChatId, name: "W", projectId: "project-t", createdAt: now, updatedAt: now }).run()
    d.insert(db.subChats).values({ id: taskSubChatId, name: "T", chatId: taskChatId, messages: "[]", createdAt: now, updatedAt: now }).run()
    d.insert(db.subChats).values({ id: plainSubChatId, name: "W", chatId: plainChatId, messages: "[]", createdAt: now, updatedAt: now }).run()
    d.insert(db.subChats).values({ id: mainSubChatId, name: "Main chat", chatId: "orchestrator-chat", messages: "[]", createdAt: now, updatedAt: now }).run()
    d.insert(db.projectTasks).values({
      id: "task-1", projectId: "project-t", orchestratorChatId: "orchestrator-chat", taskChatId, taskSubChatId,
      title: "Task", provider: "codex", model: null, status: "done", idempotencyKey: "k1", createdAt: now, updatedAt: now,
    }).run()
  })

  afterAll(() => {
    for (const provider of PROVIDERS) engine.setEngineRunForTests(provider, null)
    registryModule.setRunRegistry(null)
    db.closeDatabase()
    rmSync(profileRoot, { recursive: true, force: true })
  })

  beforeEach(() => {
    registryModule.setRunRegistry(new registryModule.RunRegistry({ log: () => {} }))
    sqlite().prepare("DELETE FROM runs").run()
    sqlite().prepare("UPDATE sub_chats SET messages = '[]', stream_id = NULL, provider = NULL, model = NULL").run()
    sqlite().prepare("UPDATE project_tasks SET provider = 'codex', model = NULL").run()
    for (const provider of PROVIDERS) engine.setEngineRunForTests(provider, completed)
  })

  it("runs.start in a task chat is a project-task run for Claude, Codex and ACP; other chats stay workspace", async () => {
    const caller = runsRouter.runsRouter.createCaller(rendererContext())
    const registry = registryModule.getRunRegistry()

    const c = await caller.start({ provider: "claude-code", clientMessageId: "m-claude",
      input: { subChatId: taskSubChatId, chatId: taskChatId, prompt: "hi", cwd, mode: "agent", model: "opus" } })
    await registry.whenFinished(c.runId)
    expect(runTarget(c.runId)).toBe("project-task")

    const x = await caller.start({ provider: "codex", clientMessageId: "m-codex", input: turn(taskSubChatId, taskChatId, "run-codex") })
    await registry.whenFinished(x.runId)
    expect(runTarget(x.runId)).toBe("project-task")

    const { runId: _r, ...kimi } = { ...turn(taskSubChatId, taskChatId, "run-kimi") }
    const k = await caller.start({ provider: "kimi", clientMessageId: "m-kimi", input: { ...kimi, runId: "run-kimi" } })
    await registry.whenFinished(k.runId)
    expect(runTarget(k.runId)).toBe("project-task")

    const w = await caller.start({ provider: "codex", clientMessageId: "m-plain", input: turn(plainSubChatId, plainChatId, "run-plain") })
    await registry.whenFinished(w.runId)
    expect(runTarget(w.runId)).toBe("workspace")
    expect(subChatEngine(plainSubChatId)).toEqual({ provider: null, model: null })
  })

  it("every accepted task turn records its engine on the task and its sub-chat", async () => {
    const caller = runsRouter.runsRouter.createCaller(rendererContext())
    const registry = registryModule.getRunRegistry()

    // An Opus turn via runs.start: the header no longer says Codex.
    const c = await caller.start({ provider: "claude-code", clientMessageId: "m-opus",
      input: { subChatId: taskSubChatId, chatId: taskChatId, prompt: "hi", cwd, mode: "agent", model: "opus" } })
    expect(taskEngine()).toEqual({ provider: "claude-code", model: "opus" })
    expect(subChatEngine()).toEqual({ provider: "claude-code", model: "opus" })
    await registry.whenFinished(c.runId)

    // Same provider without a model keeps the stored model.
    const c2 = await caller.start({ provider: "claude-code", clientMessageId: "m-opus-2",
      input: { subChatId: taskSubChatId, chatId: taskChatId, prompt: "again", cwd, mode: "agent" } })
    await registry.whenFinished(c2.runId)
    expect(taskEngine()).toEqual({ provider: "claude-code", model: "opus" })

    // A provider switch without a model drops the old provider's model.
    const x = await caller.start({ provider: "codex", clientMessageId: "m-codex", input: turn(taskSubChatId, taskChatId, "run-c") })
    await registry.whenFinished(x.runId)
    expect(taskEngine()).toEqual({ provider: "codex", model: null })
    expect(subChatEngine()).toEqual({ provider: "codex", model: null })
  })

  it("setTaskEngine and sendToTask({provider}) move the task's next runner turn to another model", async () => {
    const caller = orchestratorRouter.projectOrchestratorRouter.createCaller(rendererContext())
    const updated = await caller.setTaskEngine({ taskId: "task-1", provider: "claude-code", model: "opus" })
    expect(updated).toMatchObject({ provider: "claude-code", model: "opus" })
    expect(subChatEngine()).toEqual({ provider: "claude-code", model: "opus" })
    await expect(caller.setTaskEngine({ taskId: "task-1", provider: "not-a-provider" as any })).rejects.toThrow()

    const seen: Array<{ provider: string; model: string | null | undefined }> = []
    const fakeRunner = new runner.ProjectTaskRunner({
      isStreaming: async () => false,
      startTurn: async (input) => {
        // Task turns only: the main chat also wakes up on the task update.
        if (input.subChatId === taskSubChatId) seen.push({ provider: input.provider, model: input.model })
        return { done: Promise.resolve({ failed: false, errorText: null }), cancel: () => {} }
      },
    })
    await fakeRunner.sendToTask("task-1", "continue")
    for (let i = 0; i < 200 && seen.length === 0; i += 1) await new Promise((r) => setTimeout(r, 0))
    // The fake turn ends without a report, so the task also gets its one nudge turn, on the same engine.
    expect(seen.length).toBeGreaterThan(0)
    for (const turn of seen) expect(turn).toEqual({ provider: "claude-code", model: "opus" })

    // The router form: engine param on sendToTask switches before the turn.
    const sent = await caller.sendToTask({ taskId: "task-1", message: "now with codex", provider: "codex", model: "gpt-5.5" })
    expect(sent).toMatchObject({ provider: "codex", model: "gpt-5.5" })
    expect(subChatEngine()).toEqual({ provider: "codex", model: "gpt-5.5" })
    // The router's runner finishes that turn in the background; let it settle before the database closes.
    const settled = () => runner.projectTaskRunner.activeHeadlessSubChats().length === 0
      && (sqlite().prepare("SELECT status FROM project_tasks WHERE id = 'task-1'").get() as { status: string }).status !== "running"
    for (let i = 0; i < 400 && !settled(); i += 1) await new Promise((r) => setTimeout(r, 5))
    expect(settled()).toBe(true)
  })

  it("a project main chat's stored engine follows the turn the user sends; opening the project keeps it", async () => {
    // Created with the Settings default (kimi), then the user sends with Opus.
    sqlite().prepare("UPDATE sub_chats SET provider = 'kimi' WHERE id = ?").run(mainSubChatId)
    const caller = runsRouter.runsRouter.createCaller(rendererContext())
    const registry = registryModule.getRunRegistry()
    const c = await caller.start({ provider: "claude-code", clientMessageId: "m-main-opus",
      input: { subChatId: mainSubChatId, chatId: "orchestrator-chat", prompt: "hi", cwd, mode: "agent", model: "opus" } })
    await registry.whenFinished(c.runId)
    expect(runTarget(c.runId)).toBe("workspace")
    expect(subChatEngine(mainSubChatId)).toEqual({ provider: "claude-code", model: "opus" })

    // The sidebar opens the project with the Settings default: it no longer resets the engine.
    const orchestrator = orchestratorRouter.projectOrchestratorRouter.createCaller(rendererContext())
    await orchestrator.ensure({ projectId: "project-t", provider: "kimi" })
    expect(subChatEngine(mainSubChatId)).toEqual({ provider: "claude-code", model: "opus" })

    // A plain sub-chat that stores an engine follows the switch too.
    sqlite().prepare("UPDATE sub_chats SET provider = 'codex', model = 'gpt-5.5' WHERE id = ?").run(plainSubChatId)
    const w = await caller.start({ provider: "claude-code", clientMessageId: "m-plain-sonnet",
      input: { subChatId: plainSubChatId, chatId: plainChatId, prompt: "hi", cwd, mode: "agent", model: "sonnet" } })
    await registry.whenFinished(w.runId)
    expect(subChatEngine(plainSubChatId)).toEqual({ provider: "claude-code", model: "sonnet" })
  })

  it("reads repair a stale stored provider from the latest run, except in task chats", async () => {
    const caller = runsRouter.runsRouter.createCaller(rendererContext())
    const registry = registryModule.getRunRegistry()
    const c = await caller.start({ provider: "claude-code", clientMessageId: "m-stale-opus",
      input: { subChatId: mainSubChatId, chatId: "orchestrator-chat", prompt: "hi", cwd, mode: "agent", model: "opus" } })
    await registry.whenFinished(c.runId)
    // A row written before turns recorded their engine (as in the owner's profile).
    sqlite().prepare("UPDATE sub_chats SET provider = 'kimi', model = NULL WHERE id = ?").run(mainSubChatId)

    const chats = chatsRouter.chatsRouter.createCaller(rendererContext())
    const detail = await chats.get({ id: "orchestrator-chat" })
    expect(detail?.subChats.find((sc) => sc.id === mainSubChatId)).toMatchObject({ provider: "claude-code", model: "opus" })
    expect(await chats.getSubChat({ id: mainSubChatId, includeMessages: false })).toMatchObject({ provider: "claude-code", model: "opus" })
    // The main chat's own turns ("[Task update]") and new tasks read the same engine.
    expect(repository.getOrchestratorSubChat("orchestrator-chat")).toMatchObject({ provider: "claude-code", model: "opus" })
    // Nothing is written at read time.
    expect(subChatEngine(mainSubChatId)).toEqual({ provider: "kimi", model: null })

    // A task chat may be moved ahead of its next turn (setTaskEngine): it is shown as stored.
    const t = await caller.start({ provider: "claude-code", clientMessageId: "m-task-opus",
      input: { subChatId: taskSubChatId, chatId: taskChatId, prompt: "hi", cwd, mode: "agent", model: "opus" } })
    await registry.whenFinished(t.runId)
    sqlite().prepare("UPDATE sub_chats SET provider = 'codex', model = NULL WHERE id = ?").run(taskSubChatId)
    const task = await chats.get({ id: taskChatId })
    expect(task?.subChats.find((sc) => sc.id === taskSubChatId)).toMatchObject({ provider: "codex", model: null })
  })
})
