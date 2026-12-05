/**
 * Failed / dismissed / resolved project tasks, model validation and the
 * startup model audit against a real profile database. better-sqlite3 is built
 * for Electron's ABI:
 *
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs \
 *     run src/main/lib/project-orchestrator/__tests__/task-attention.integration.test.ts
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import type { SubagentCatalog } from "../../../../shared/subagent-selection"
import type { EngineTurnInput } from "../runner"

type Db = typeof import("../../db")

const CURRENT = ["gpt-6-luna", "gpt-5.6-terra", "gpt-5.6-luna"]
const catalog = async (): Promise<SubagentCatalog> => ({
  providers: [{
    id: "codex", label: "Codex", codingSubagentSupported: true, configured: true, available: true, detail: null,
    modelSource: "runtime", models: CURRENT.map(id => ({ id, name: id })), supportsProviderDefault: true,
    defaultModelId: "gpt-6-luna", allowsCustomModel: false, stale: false,
  }],
})
const offline = async (): Promise<SubagentCatalog> => { throw new Error("offline") }
/** Claude Code's runtime catalog lists only the CLI aliases. */
const claudeCatalog = async (): Promise<SubagentCatalog> => ({
  providers: [{
    id: "claude-code", label: "Claude Code", codingSubagentSupported: true, configured: true, available: true, detail: null,
    modelSource: "runtime", models: ["default", "opus", "sonnet", "haiku"].map(id => ({ id, name: id })), supportsProviderDefault: true,
    defaultModelId: null, allowsCustomModel: false, stale: false,
  }],
})
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

describe.skipIf(!process.versions.electron)("project task attention (real SQLite)", () => {
  let profileRoot: string
  let db: Db
  let repository: typeof import("../repository")
  let views: typeof import("../execution-view")
  let audit: typeof import("../model-audit")
  let runnerModule: typeof import("../runner")
  let chatAttention: typeof import("../chat-attention")
  let counter = 0

  const sqlite = () => db.getSqlite()

  function insertTask(input: { status: string; model: string | null; mode?: string; messages?: unknown[]; provider?: string; effort?: string | null }) {
    const provider = input.provider ?? "codex"
    counter += 1
    const id = `task-${counter}`
    const now = new Date(Date.now() - 120_000)
    const drizzle = db.getDatabase()
    drizzle.insert(db.chats).values({ id: `chat-${id}`, name: id, projectId: "project-1", kind: "workspace", parentChatId: "main-chat", createdAt: now, updatedAt: now }).run()
    drizzle.insert(db.subChats).values({ id: `sub-${id}`, chatId: `chat-${id}`, provider, model: input.model, mode: input.mode ?? "agent",
      messages: JSON.stringify(input.messages ?? [{ id: "u1", role: "user", parts: [{ type: "text", text: "do it" }] }]), createdAt: now, updatedAt: now }).run()
    drizzle.insert(db.projectTasks).values({
      id, projectId: "project-1", orchestratorChatId: "main-chat", taskChatId: `chat-${id}`, taskSubChatId: `sub-${id}`,
      title: `Task ${counter}`, brief: JSON.stringify({ objective: "do it" }), provider, model: input.model, effort: input.effort ?? null,
      status: input.status as never, idempotencyKey: `k-${id}`, createdAt: now, updatedAt: now,
      ...(input.status === "done" || input.status === "failed" ? { finishedAt: now } : {}),
    }).run()
    return id
  }

  const view = (id: string) => views.getTaskExecutionView(repository.getTask(id)!)

  beforeAll(async () => {
    profileRoot = mkdtempSync(join(tmpdir(), "gora-task-attention-"))
    const { installRuntime } = await import("../../../runtime")
    const { createTestRuntime } = await import("../../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot }))
    db = await import("../../db")
    db.initDatabase()
    repository = await import("../repository")
    views = await import("../execution-view")
    audit = await import("../model-audit")
    runnerModule = await import("../runner")
    chatAttention = await import("../chat-attention")
    const now = new Date()
    db.getDatabase().insert(db.projects).values({ id: "project-1", name: "orders", path: profileRoot, createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.chats).values({ id: "main-chat", name: "orders", projectId: "project-1", kind: "project", createdAt: now, updatedAt: now }).run()
  })

  afterAll(() => {
    db.closeDatabase()
    rmSync(profileRoot, { recursive: true, force: true })
  })

  beforeEach(() => {
    sqlite().prepare("DELETE FROM project_tasks").run()
    sqlite().prepare("DELETE FROM runs").run()
    sqlite().prepare("DELETE FROM hub_runtime WHERE key LIKE 'project-task:%' OR key LIKE 'chat-attention:%'").run()
  })

  it("startup audit marks parked tasks on a dropped model failed, idempotently, and skips offline catalogs", async () => {
    const dead = insertTask({ status: "needs_input", model: "gpt-6.1-sol[xhigh]" })
    const alive = insertTask({ status: "needs_input", model: "gpt-6-luna[xhigh]" })
    const done = insertTask({ status: "done", model: "gpt-6.1-sol[xhigh]" })

    expect(await audit.markTasksWithUnavailableModels({ loadCatalog: offline })).toMatchObject({ marked: [], skippedProviders: ["codex"] })
    expect(repository.getTask(dead)!.status).toBe("needs_input")

    const first = await audit.markTasksWithUnavailableModels({ loadCatalog: catalog })
    expect(first.marked).toEqual([dead])
    const marked = repository.getTask(dead)!
    expect(marked).toMatchObject({ status: "failed" })
    expect(marked.lastError).toContain("gpt-6.1-sol[xhigh]")
    expect(repository.getTask(alive)!.status).toBe("needs_input")
    expect(repository.getTask(done)!.status).toBe("done")

    const second = await audit.markTasksWithUnavailableModels({ loadCatalog: catalog })
    expect(second.marked).toEqual([])
    expect(repository.getTask(dead)!.revision).toBe(marked.revision)

    // What the task list, header and sidebar read: «Ошибка», not active.
    expect(view(dead)).toMatchObject({
      status: "failed", dismissed: false,
      attention: { kind: "failed", reason: "ошибка: модель недоступна", modelUnavailable: true },
    })
    expect(view(alive).attention).toMatchObject({ kind: "needs_input", reason: "ждёт ответа владельца" })
  })

  it("a failing run's error is the failed task's attention, and an uncertain later mark does not reopen it", () => {
    const id = insertTask({ status: "failed", model: "gpt-6.1-sol[xhigh]" })
    const finishedAt = repository.getTask(id)!.finishedAt!
    sqlite().prepare(`INSERT INTO runs (id, client_message_id, request_hash, sub_chat_id, chat_id, target, provider, status, owner_epoch,
        last_seq, input_json, error_text, accepted_at, started_at, finished_at, created_at, updated_at)
      VALUES ('r1', 'm1', 'h1', ?, ?, 'project-task', 'codex', 'uncertain', 0, 0, '{}', 'Interrupted by restart', ?, ?, ?, ?, ?)`)
      .run(`sub-${id}`, `chat-${id}`, finishedAt - 5_000, finishedAt - 5_000, finishedAt + 60_000, finishedAt - 5_000, finishedAt + 60_000)
    expect(view(id).status).toBe("failed")
  })

  it("retry on a dead model goes through the routing gate (no nearest-name swap) and says so in the turn", async () => {
    const id = insertTask({ status: "failed", model: "gpt-6.1-sol[xhigh]", effort: "xhigh" })
    const turns: EngineTurnInput[] = []
    const runner = new runnerModule.ProjectTaskRunner({
      loadCatalog: catalog,
      loadFullCatalog: catalog,
      isStreaming: async () => false,
      startTurn: async (input) => {
        turns.push(input)
        return { done: Promise.resolve({ failed: false, errorText: null }), cancel: () => {} }
      },
    })
    const result = await runner.retryTask(id)
    // The gate keeps Codex on its own default model: "gpt-6-luna" was never picked by name similarity.
    expect(result.modelSubstitution).toMatchObject({ from: "gpt-6.1-sol[xhigh]", to: "codex" })
    expect(result.modelSubstitution!.notice).toContain("routing gate")
    for (let i = 0; i < 50 && turns.length === 0; i++) await tick()
    expect(turns).toHaveLength(1)
    expect(turns[0]).toMatchObject({ provider: "codex" })
    expect(turns[0].model).not.toBe("gpt-6-luna[xhigh]")
    expect(turns[0].prompt).toContain('Model "gpt-6.1-sol[xhigh]" is no longer available for codex')
    expect(repository.getTask(id)!.model).toBeNull()
    expect(repository.getSubChatEngine(repository.getTask(id)!).model).toBeNull()

    // An offline catalog lets the requested model through unchanged.
    const other = insertTask({ status: "failed", model: "gpt-6.1-sol[xhigh]" })
    const offlineRunner = new runnerModule.ProjectTaskRunner({ loadCatalog: offline, isStreaming: async () => false,
      startTurn: async () => ({ done: new Promise(() => {}), cancel: () => {} }) })
    expect(await offlineRunner.ensureTaskModel(other)).toBeNull()
    expect(repository.getTask(other)!.model).toBe("gpt-6.1-sol[xhigh]")
  })

  it("setTaskEngine-style validation substitutes an explicitly requested dead model", async () => {
    const id = insertTask({ status: "needs_input", model: "gpt-6-luna" })
    const runner = new runnerModule.ProjectTaskRunner({ loadCatalog: catalog, loadFullCatalog: catalog })
    const substitution = await runner.ensureTaskModel(id, { provider: "codex", model: "gpt-6.1-sol[high]" })
    expect(substitution).toMatchObject({ from: "gpt-6.1-sol[high]", to: "codex" })
    expect(repository.getTask(id)!.model).toBeNull()
  })

  it("a dead model with no readable engine catalog is refused with the valid models, the task keeps its engine", async () => {
    const id = insertTask({ status: "needs_input", model: "gpt-6.1-sol[high]" })
    const runner = new runnerModule.ProjectTaskRunner({ loadCatalog: catalog, loadFullCatalog: offline })
    await expect(runner.ensureTaskModel(id)).rejects.toThrow(/no longer available for codex.*gpt-6-luna/)
    expect(repository.getTask(id)!.model).toBe("gpt-6.1-sol[high]")
  })

  it("a dead model on an engine the owner's rules forbid moves the task to an allowed engine, with a notice and a handover", async () => {
    const both = async (): Promise<SubagentCatalog> => ({ providers: [...(await catalog()).providers, ...(await claudeCatalog()).providers] })
    const { saveRoutingPolicy } = await import("../../subagents/routing-store")
    expect(saveRoutingPolicy({ scope: { kind: "global" }, expectedRevision: 0, policy: { forbid: [{ provider: "codex" }] } })).toMatchObject({ ok: true })
    try {
      const id = insertTask({ status: "needs_input", model: "gpt-6.1-sol[high]" })
      const runner = new runnerModule.ProjectTaskRunner({ loadCatalog: both, loadFullCatalog: both })
      const substitution = await runner.ensureTaskModel(id)
      expect(substitution).toMatchObject({ from: "gpt-6.1-sol[high]" })
      expect(substitution!.notice).toContain("routing gate")
      expect(substitution!.notice).toContain("claude-code")
      expect(repository.getSubChatEngine(repository.getTask(id)!).provider).toBe("claude-code")
    } finally {
      sqlite().prepare("DELETE FROM hub_runtime WHERE key = 'subagent_routing'").run()
    }
  })

  it("the owner naming a dead model gets the strict refusal with the valid ones, never a swap", async () => {
    const id = insertTask({ status: "needs_input", model: "gpt-6-luna" })
    const runner = new runnerModule.ProjectTaskRunner({ loadCatalog: catalog, loadFullCatalog: catalog })
    await expect(runner.ensureTaskModel(id, { provider: "codex", model: "gpt-6.1-sol[high]" }, { strict: true })).rejects.toThrow(/not available for codex.*gpt-6-luna/)
    expect(repository.getTask(id)!.model).toBe("gpt-6-luna")
  })

  it("a level tag the provider does not take is trimmed, not routed (the base model is alive)", async () => {
    const id = insertTask({ status: "needs_input", provider: "claude-code", model: "opus[high]" })
    const runner = new runnerModule.ProjectTaskRunner({ loadCatalog: claudeCatalog, loadFullCatalog: offline })
    expect(await runner.ensureTaskModel(id)).toMatchObject({ from: "opus[high]", to: "opus" })
    expect(repository.getTask(id)!.model).toBe("opus")
  })

  it("a Claude task on a full model id starts its turn on that id with its effort, never on default", async () => {
    const id = insertTask({ status: "failed", provider: "claude-code", model: "claude-sonnet-5-5", effort: "xhigh" })
    const turns: EngineTurnInput[] = []
    const runner = new runnerModule.ProjectTaskRunner({
      loadCatalog: claudeCatalog,
      isStreaming: async () => false,
      startTurn: async (input) => {
        turns.push(input)
        return { done: Promise.resolve({ failed: false, errorText: null }), cancel: () => {} }
      },
    })
    const result = await runner.retryTask(id)
    expect(result.modelSubstitution).toBeUndefined()
    for (let i = 0; i < 50 && turns.length === 0; i++) await tick()
    expect(turns[0]).toMatchObject({ provider: "claude-code", model: "claude-sonnet-5-5", effort: "xhigh" })
    expect(turns[0].prompt).not.toContain("no longer available")
    expect(repository.getSubChatEngine(repository.getTask(id)!)).toEqual({ provider: "claude-code", model: "claude-sonnet-5-5" })
  })

  it("an engine switch never keeps an effort chosen for another engine", async () => {
    const id = insertTask({ status: "needs_input", provider: "claude-code", model: "opus", effort: "xhigh" })
    await repository.setTaskEngine(id, { provider: "claude-code", model: "sonnet" })
    expect(repository.getTask(id)!.effort).toBe("xhigh")
    await repository.setTaskEngine(id, { provider: "codex", model: "gpt-6-luna[low]" })
    expect(repository.getTask(id)).toMatchObject({ provider: "codex", model: "gpt-6-luna[low]", effort: "low" })
    await repository.setTaskEngine(id, { provider: "claude-code", model: "opus" })
    expect(repository.getTask(id)!.effort).toBeNull()
    await repository.setTaskEngine(id, { provider: "codex", model: "gpt-6-luna" })
    expect(repository.getTask(id)!.effort).toBeNull()

    // The runner's switch (trpc setTaskEngine / sendToTask) goes through the same path.
    const other = insertTask({ status: "needs_input", provider: "claude-code", model: "opus", effort: "max" })
    await new runnerModule.ProjectTaskRunner({ loadCatalog: catalog }).ensureTaskModel(other, { provider: "codex", model: "gpt-6-luna" })
    expect(repository.getTask(other)).toMatchObject({ provider: "codex", model: "gpt-6-luna", effort: null })
  })

  it("a turn typed into a task chat on another engine drops the old engine's effort (the runner reads it next)", async () => {
    const { recordTaskTurnEngine } = await import("../../runs/targets")
    const id = insertTask({ status: "needs_input", provider: "claude-code", model: "opus", effort: "max" })
    const ids = { chatId: `chat-${id}`, subChatId: `sub-${id}` }
    recordTaskTurnEngine({ ...ids, provider: "claude-code", model: "sonnet" })
    expect(repository.getTask(id)!.effort).toBe("max")
    recordTaskTurnEngine({ ...ids, provider: "codex", model: "gpt-6-luna[low]" })
    expect(repository.getTask(id)).toMatchObject({ provider: "codex", model: "gpt-6-luna[low]", effort: "low" })
    recordTaskTurnEngine({ ...ids, provider: "claude-code", model: "opus" })
    expect(repository.getTask(id)!.effort).toBeNull()
  })

  it("an engine the owner names is checked strictly: a model the catalog lacks is refused, never swapped for a similar one", async () => {
    const id = insertTask({ status: "needs_input", model: "gpt-6-luna" })
    const runner = new runnerModule.ProjectTaskRunner({ loadCatalog: catalog })
    await expect(runner.ensureTaskModel(id, { provider: "codex", model: "gpt-6.1-sol[high]" }, { strict: true })).rejects.toThrow(/not available for codex.*gpt-6-luna/)
    expect(repository.getTask(id)!.model).toBe("gpt-6-luna")
    await runner.ensureTaskModel(id, { provider: "codex", model: "gpt-6-luna[high]" }, { strict: true })
    expect(repository.getTask(id)!.model).toBe("gpt-6-luna[high]")
  })

  it("switchTaskEngine moves a finished task to a checked engine, resets its effort and tells the next turn where the work stands", async () => {
    const id = insertTask({ status: "done", provider: "claude-code", model: "opus", effort: "max" })
    const turns: EngineTurnInput[] = []
    const runner = new runnerModule.ProjectTaskRunner({
      loadCatalog: catalog, isStreaming: async () => false,
      startTurn: async (input) => { turns.push(input); return { done: Promise.resolve({ failed: false, errorText: null }), cancel: () => {} } },
    })
    await runner.switchTaskEngine(id, { provider: "codex", model: "gpt-6-luna[high]", effort: "high" })
    expect(repository.getTask(id)).toMatchObject({ provider: "codex", model: "gpt-6-luna[high]", effort: "high" })
    await runner.sendToTask(id, "now review it")
    for (let i = 0; i < 50 && turns.length === 0; i++) await tick()
    expect(turns[0]).toMatchObject({ provider: "codex", model: "gpt-6-luna[high]", effort: "high" })
    expect(turns[0].prompt).toContain("started on claude-code and continues on you (codex)")
  })

  it("a retry may run a finished task again, only when the main agent asks for it", async () => {
    const id = insertTask({ status: "done", model: "gpt-6-luna" })
    const runner = new runnerModule.ProjectTaskRunner({ loadCatalog: catalog, isStreaming: async () => false, startTurn: async () => ({ done: new Promise(() => {}), cancel: () => {} }) })
    await expect(runner.retryTask(id)).rejects.toThrow(/cannot be retried/)
    await expect(runner.retryTask(id, undefined, { reopenDone: true })).resolves.toMatchObject({ id })
  })

  it("a resumed turn nobody typed leaves an engine the policy now forbids; a line the owner typed keeps it", async () => {
    const { saveRoutingPolicy } = await import("../../subagents/routing-store")
    const both = async (): Promise<SubagentCatalog> => ({ providers: [...(await claudeCatalog()).providers, ...(await catalog()).providers] })
    saveRoutingPolicy({ scope: { kind: "global" }, expectedRevision: 0, policy: { forbid: [{ provider: "claude-code" }] } })
    try {
      const run = async (typed: boolean) => {
        const id = insertTask({ status: "needs_input", provider: "claude-code", model: "sonnet", effort: "high" })
        const turns: EngineTurnInput[] = []
        const runner = new runnerModule.ProjectTaskRunner({
          loadCatalog: both, loadFullCatalog: both, isStreaming: async () => false,
          startTurn: async (input) => { turns.push(input); return { done: Promise.resolve({ failed: false, errorText: null }), cancel: () => {} } },
        })
        await runner.sendToTask(id, "continue", "interrupt", typed ? undefined : { kind: "agent", from: "main chat", status: "info" })
        for (let i = 0; i < 80 && turns.length === 0; i++) await tick()
        return turns[0]
      }
      const moved = await run(false)
      expect(moved).toMatchObject({ provider: "codex" })
      expect(moved!.prompt).toMatch(/Routing chose/)
      expect(await run(true)).toMatchObject({ provider: "claude-code", model: "sonnet" })
    } finally {
      sqlite().prepare("DELETE FROM hub_runtime WHERE key = 'subagent_routing'").run()
    }
  })

  it("dismiss is a stored final state hidden from active lists; resolve turns needs_input into done", async () => {
    const failed = insertTask({ status: "failed", model: "gpt-6.1-sol[xhigh]" })
    const waiting = insertTask({ status: "needs_input", model: "gpt-6-luna" })
    const runner = new runnerModule.ProjectTaskRunner({ loadCatalog: catalog })

    await runner.dismissTask(failed)
    expect(repository.getTask(failed)!.status).toBe("cancelled")
    expect(view(failed)).toMatchObject({ status: "cancelled", dismissed: true, attention: null })
    await expect(runner.retryTask(failed)).rejects.toThrow(/cannot be retried/)

    await runner.resolveTask(waiting)
    expect(view(waiting)).toMatchObject({ status: "done", attention: null })
    await expect(runner.resolveTask(waiting)).rejects.toThrow(/needs input/)

    const listed = views.getTaskExecutionViews(repository.listTasks("main-chat", { limit: -1 }))
    expect(listed.filter(task => task.attention)).toEqual([])
  })

  it("chat plan approvals clear when resolved, and come back on a newer plan", () => {
    const plan = (id: string) => ({ id, role: "assistant", parts: [{ type: "tool-ExitPlanMode", output: {} }] })
    const id = insertTask({ status: "running", model: "gpt-6-luna", mode: "plan", messages: [{ id: "u1", role: "user" }, plan("a1")] })
    const rows = () => db.getDatabase().select({ chatId: db.subChats.chatId, subChatId: db.subChats.id, mode: db.subChats.mode, messages: db.subChats.messages })
      .from(db.subChats).all().filter(row => row.subChatId === `sub-${id}`)
    expect(chatAttention.pendingPlanApprovals(rows())).toEqual([{ subChatId: `sub-${id}`, chatId: `chat-${id}` }])

    // «Отметить решённым» on the Main chat covers its child chats.
    expect(chatAttention.resolveChatAttention("main-chat", { includeChildren: true })).toContain(`sub-${id}`)
    expect(chatAttention.pendingPlanApprovals(rows())).toEqual([])

    db.getSqlite().prepare("UPDATE sub_chats SET messages = ? WHERE id = ?")
      .run(JSON.stringify([{ id: "u1", role: "user" }, plan("a1"), { id: "u2", role: "user" }, plan("a2")]), `sub-${id}`)
    expect(chatAttention.pendingPlanApprovals(rows())).toHaveLength(1)
  })
})
