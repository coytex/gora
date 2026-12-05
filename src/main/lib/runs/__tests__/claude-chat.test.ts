/**
 * Claude turns on the durable RunRegistry through the shared engine pipeline
 * (S11): `runs.start` + `runs.attach` stream plain UIMessageChunks and finish
 * after the transcript save; a viewer leaving does not abort the engine —
 * `runs.cancel` does. A fake engine replaces the Claude adapter's `run`; no
 * provider, no network. better-sqlite3 is built for Electron's ABI, so run
 * this file with Electron's Node:
 *
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs \
 *     run src/main/lib/runs/__tests__/claude-chat.test.ts
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { UIMessageChunk } from "../../claude/types"
import type { EngineTurn } from "../engine"
import type { RunOutcome, RunViewerEvent } from "../registry"

const availability = vi.hoisted(() => ({
  assertProviderAvailable: vi.fn(async (_provider: string) => {}),
  getProviderRuntimeSecrets: vi.fn(async () => ({ customModel: null })),
}))
vi.mock("../../provider-availability", () => ({
  assertProviderAvailable: availability.assertProviderAvailable,
  getProviderRuntimeSecrets: availability.getProviderRuntimeSecrets,
  ProviderUnavailableError: class ProviderUnavailableError extends Error {},
}))

type Db = typeof import("../../db")
type EngineModule = typeof import("../engine")
type ClaudeModule = typeof import("../../trpc/routers/claude")
type RunsRouterModule = typeof import("../../trpc/routers/runs")
type TrpcModule = typeof import("../../trpc")
type RegistryModule = typeof import("../registry")
type Messages = typeof import("../../workspace-intelligence/sub-chat-messages")

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const until = async (predicate: () => boolean, label: string) => {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return
    await tick()
  }
  throw new Error(`timed out waiting for ${label}`)
}

function gate() {
  let open!: () => void
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { open, opened }
}

interface Subscription {
  chunks: UIMessageChunk[]
  completed: boolean
  error: unknown
  runId: string
  unsubscribe(): void
}

describe.skipIf(!process.versions.electron)("Claude turns over the durable run registry (fake engine)", () => {
  let profileRoot: string
  let db: Db
  let engine: EngineModule
  let claude: ClaudeModule
  let runsRouter: RunsRouterModule
  let trpc: TrpcModule
  let registryModule: RegistryModule
  let messages: Messages
  const subChatId = "sub-chat-compat"
  const chatId = "chat-compat"
  const baseInput = {
    subChatId,
    chatId,
    prompt: "hello there",
    cwd: "/tmp/project",
    mode: "agent" as const,
  }

  const transcript = () =>
    JSON.parse(
      (db.getSqlite().prepare("SELECT messages FROM sub_chats WHERE id = ?").get(subChatId) as { messages: string }).messages,
    ) as Array<{ id: string; role: string; parts: any[]; metadata?: any }>
  const runRows = () => db.getSqlite().prepare("SELECT id, status, error_text FROM runs ORDER BY created_at").all() as Array<{
    id: string
    status: string
    error_text: string | null
  }>

  const rendererContext = () => trpc.createLocalRendererContext({ getWindow: () => null, windowId: 1 })
  const caller = (ctx = rendererContext()) => runsRouter.runsRouter.createCaller(ctx)
  const fakeEngine = (run: (turn: EngineTurn<any, any>) => Promise<RunOutcome>) => engine.setEngineRunForTests("claude-code", run)

  /** The renderer's wire: runs.start, then runs.attach from the beginning; chunks are the run's events. */
  const subscribe = async (ctx: ReturnType<typeof rendererContext>, input: Record<string, unknown> = {}, clientMessageId = crypto.randomUUID()): Promise<Subscription> => {
    const started = await caller(ctx).start({ provider: "claude-code", clientMessageId, input: { ...baseInput, ...input } })
    const observable = (await caller(ctx).attach({ runId: started.runId, afterSeq: 0 })) as unknown as {
      subscribe(observer: { next(e: RunViewerEvent): void; error(e: unknown): void; complete(): void }): { unsubscribe(): void }
    }
    const result: Subscription = { chunks: [], completed: false, error: null, runId: started.runId, unsubscribe: () => {} }
    const sub = observable.subscribe({
      next: (event) => {
        if (event.type === "event") result.chunks.push(event.event)
      },
      error: (error) => {
        result.error = error
      },
      complete: () => {
        result.completed = true
      },
    })
    result.unsubscribe = () => sub.unsubscribe()
    return result
  }

  const saveAssistant = (id: string, text: string) =>
    messages.appendSubChatMessages(db.getSqlite(), {
      subChatId,
      messages: [{ id, role: "assistant", parts: [{ type: "text", text }] }],
      streamId: null,
    })

  beforeAll(async () => {
    profileRoot = mkdtempSync(join(tmpdir(), "gora-runs-claude-chat-"))
    const { installRuntime } = await import("../../../runtime")
    const { createTestRuntime } = await import("../../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot }))
    db = await import("../../db")
    db.initDatabase()
    registryModule = await import("../registry")
    engine = await import("../engine")
    messages = await import("../../workspace-intelligence/sub-chat-messages")
    trpc = await import("../../trpc")
    claude = await import("../../trpc/routers/claude")
    runsRouter = await import("../../trpc/routers/runs")

    const now = new Date()
    db.getDatabase().insert(db.projects).values({ id: "project-compat", name: "P", path: "/tmp/project", createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.chats).values({ id: chatId, name: "C", projectId: "project-compat", createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.subChats).values({ id: subChatId, name: "S", chatId, messages: "[]", createdAt: now, updatedAt: now }).run()
  })

  afterAll(() => {
    engine.setEngineRunForTests("claude-code", null)
    registryModule.setRunRegistry(null)
    db.closeDatabase()
    rmSync(profileRoot, { recursive: true, force: true })
  })

  beforeEach(() => {
    registryModule.setRunRegistry(new registryModule.RunRegistry({ log: () => {} }))
    db.getSqlite().prepare("UPDATE sub_chats SET messages = '[]', stream_id = NULL WHERE id = ?").run(subChatId)
    db.getSqlite().prepare("DELETE FROM runs").run()
    availability.assertProviderAvailable.mockClear()
    availability.assertProviderAvailable.mockImplementation(async () => {})
  })

  it("streams the engine's chunks and finishes after the transcript save", async () => {
    const seen: { prompt?: string; userMessageText?: string; customModel?: unknown; cwd?: string } = {}
    fakeEngine(async (turn): Promise<RunOutcome> => {
      seen.prompt = turn.input.prompt
      seen.userMessageText = (turn.run.userMessage?.parts[0] as { text: string }).text
      seen.customModel = turn.prepared.runtimeSecrets.customModel
      seen.cwd = turn.scope.cwd
      turn.run.sink.emit({ type: "start" })
      turn.run.sink.emit({ type: "text-start", id: "t" })
      turn.run.sink.emit({ type: "text-delta", id: "t", delta: "Hi" })
      turn.run.sink.emit({ type: "text-end", id: "t" })
      saveAssistant("assistant-1", "Hi")
      return {
        status: "completed",
        providerSessionId: "sess",
        finishChunk: { type: "finish", messageMetadata: { sessionId: "sess" } },
      }
    })

    const sub = await subscribe(rendererContext())
    await until(() => sub.completed, "stream completion")

    expect(sub.chunks).toEqual([
      { type: "start" },
      { type: "text-start", id: "t" },
      { type: "text-delta", id: "t", delta: "Hi" },
      { type: "text-end", id: "t" },
      { type: "finish", messageMetadata: { sessionId: "sess" } },
    ])
    expect(sub.error).toBeNull()
    expect(seen).toEqual({ prompt: "hello there", userMessageText: "hello there", customModel: null, cwd: "/tmp/project" })
    expect(availability.assertProviderAvailable).toHaveBeenCalledWith("claude-code")

    const saved = transcript()
    expect(saved.map((m) => m.role)).toEqual(["user", "assistant"])
    expect(saved[0].parts).toEqual([{ type: "text", text: "hello there" }])
    expect(saved[0].metadata).toEqual({ provider: "claude-code", createdAt: expect.any(Number) })
    expect(runRows()).toEqual([{ id: expect.any(String), status: "completed", error_text: null }])
    expect(claude.isClaudeSubChatStreaming(subChatId)).toBe(false)
    expect(claude.hasActiveClaudeSessions()).toBe(false)
  })

  it("unsubscribing mid-stream only detaches: the run keeps going and still saves its message", async () => {
    const g = gate()
    let signal: AbortSignal | null = null
    fakeEngine(async ({ run }): Promise<RunOutcome> => {
      signal = run.signal
      run.sink.emit({ type: "start" })
      await g.opened
      run.sink.emit({ type: "finish-step" })
      saveAssistant("assistant-2", "later")
      return { status: "completed" }
    })

    const sub = await subscribe(rendererContext())
    await until(() => sub.chunks.length === 1, "first chunk")
    const [runRow] = runRows()
    sub.unsubscribe()
    await tick()

    expect(signal!.aborted).toBe(false)
    expect(claude.isClaudeSubChatStreaming(subChatId)).toBe(true)
    expect(claude.hasActiveClaudeSessions()).toBe(true)
    expect(registryModule.getRunRegistry().isActive(subChatId)).toBe(true)

    g.open()
    const finished = await registryModule.getRunRegistry().whenFinished(runRow.id)
    expect(finished.status).toBe("completed")
    expect(transcript().map((m) => m.id)).toEqual([expect.any(String), "assistant-2"])
    // The detached viewer saw nothing after it left and was not completed.
    expect(sub.chunks.map((c) => c.type)).toEqual(["start"])
    expect(sub.completed).toBe(false)
    expect(claude.isClaudeSubChatStreaming(subChatId)).toBe(false)
  })

  it("runs.cancel aborts the sub-chat's active run and the stream ends with finish", async () => {
    fakeEngine(async ({ run }): Promise<RunOutcome> => {
      run.sink.emit({ type: "start" })
      await new Promise<void>((resolve) => run.signal.addEventListener("abort", () => resolve(), { once: true }))
      saveAssistant("assistant-partial", "part")
      return { status: "cancelled" }
    })
    const ctx = rendererContext()
    const sub = await subscribe(ctx)
    await until(() => sub.chunks.length === 1, "first chunk")

    expect(await caller(ctx).cancel({ runId: sub.runId })).toEqual({ cancelled: true })
    await until(() => sub.completed, "stream completion")
    expect(sub.chunks.map((c) => c.type)).toEqual(["start", "finish"])
    expect(runRows()).toEqual([{ id: sub.runId, status: "cancelled", error_text: "Cancelled by user" }])
    expect(transcript().map((m) => m.id)).toEqual([expect.any(String), "assistant-partial"])
    expect(await caller(ctx).cancel({ runId: sub.runId })).toEqual({ cancelled: false })
  })

  it("a headless owner that goes away cancels the run it started", async () => {
    let signal: AbortSignal | null = null
    fakeEngine(async ({ run }): Promise<RunOutcome> => {
      signal = run.signal
      run.sink.emit({ type: "start" })
      await new Promise<void>((resolve) => run.signal.addEventListener("abort", () => resolve(), { once: true }))
      return { status: "cancelled" }
    })
    const owner = new AbortController()
    const started = await engine.startEngineRun(claude.claudeAdapter, baseInput, { signal: owner.signal })
    await until(() => runRows()[0]?.status === "running", "run start")
    owner.abort()
    expect(signal!.aborted).toBe(true)
    const finished = await registryModule.getRunRegistry().whenFinished(started.runId)
    expect(finished).toMatchObject({ status: "cancelled", errorText: "Owner unsubscribed" })
  })

  it("a failure before acceptance rejects the start and persists nothing", async () => {
    availability.assertProviderAvailable.mockImplementationOnce(async () => {
      throw new Error("Claude Code is not connected")
    })
    const run = vi.fn(async (): Promise<RunOutcome> => ({ status: "completed" }))
    fakeEngine(run)
    await expect(caller().start({ provider: "claude-code", clientMessageId: "rejected", input: baseInput })).rejects.toThrow("Claude Code is not connected")
    expect(run).not.toHaveBeenCalled()
    expect(runRows()).toEqual([])
    expect(transcript()).toEqual([])
  })

  it("abortAllClaudeSessions cancels every active Claude run (shutdown path)", async () => {
    fakeEngine(async ({ run }): Promise<RunOutcome> => {
      await new Promise<void>((resolve) => run.signal.addEventListener("abort", () => resolve(), { once: true }))
      return { status: "cancelled" }
    })
    const sub = await subscribe(rendererContext())
    await until(() => runRows().length === 1 && runRows()[0].status === "running", "run start")
    claude.abortAllClaudeSessions()
    await until(() => sub.completed, "stream completion")
    expect(runRows()[0]).toMatchObject({ status: "cancelled", error_text: "Runtime shutting down" })
  })

  it("runs.start dedupes by client message id and runs.attach replays from a cursor", async () => {
    const g = gate()
    const run = vi.fn(async ({ run }: EngineTurn<any, any>): Promise<RunOutcome> => {
      run.sink.emit({ type: "start" })
      run.sink.emit({ type: "start-step" })
      await g.opened
      run.sink.emit({ type: "finish-step" })
      saveAssistant("assistant-3", "ok")
      return { status: "completed" }
    })
    fakeEngine(run)
    const rpc = caller()

    const first = await rpc.start({ provider: "claude-code", clientMessageId: "ui-msg-1", input: baseInput })
    expect(first).toMatchObject({ runId: expect.any(String), status: "accepted", lastSeq: 0, deduplicated: false })
    await until(() => runRows()[0]?.status === "running", "run start")
    const again = await rpc.start({ provider: "claude-code", clientMessageId: "ui-msg-1", input: baseInput })
    expect(again).toMatchObject({ runId: first.runId, status: "running", lastSeq: 2, deduplicated: true })
    await expect(
      rpc.start({ provider: "claude-code", clientMessageId: "ui-msg-1", input: { ...baseInput, prompt: "changed" } }),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    expect(run).toHaveBeenCalledTimes(1)
    expect(transcript().map((m) => m.id)).toEqual(["ui-msg-1"]) // the renderer's id is the message id

    const events: RunViewerEvent[] = []
    let completed = false
    const observable = (await rpc.attach({ runId: first.runId, afterSeq: 1 })) as unknown as {
      subscribe(observer: { next(e: RunViewerEvent): void; error(e: unknown): void; complete(): void }): { unsubscribe(): void }
    }
    observable.subscribe({ next: (e) => events.push(e), error: () => {}, complete: () => (completed = true) })
    expect(events[0]).toMatchObject({ type: "snapshot", run: { id: first.runId, status: "running" } })
    expect(events.slice(1)).toEqual([{ type: "event", seq: 2, event: { type: "start-step" } }])

    g.open()
    await until(() => completed, "attach completion")
    expect(events.slice(1).map((e) => (e as { seq: number }).seq)).toEqual([2, 3, 4])
    expect((events[3] as { event: UIMessageChunk }).event).toEqual({ type: "finish" })
    expect(await rpc.get({ runId: first.runId })).toMatchObject({ status: "completed", lastSeq: 4 })
    expect(await rpc.listActive()).toEqual([])
    expect(await rpc.cancel({ runId: first.runId })).toEqual({ cancelled: false })
  })

  it("the question wait is the owner's setting: six hours then stop by default, kept on the runtime, closed to agents", async () => {
    const { getAskUserWait } = await import("../ask-user-wait")
    const rpc = caller()
    expect(await rpc.askUserWait()).toEqual({ mode: "stop-6h" })
    expect(await rpc.setAskUserWait({ mode: "continue-6h" })).toEqual({ mode: "continue-6h" })
    expect(await rpc.askUserWait()).toEqual({ mode: "continue-6h" })
    expect(getAskUserWait()).toEqual({ mode: "continue-6h", timeoutMs: 6 * 60 * 60_000, onTimeout: "continue" })
    await expect(rpc.setAskUserWait({ mode: "forever" as never })).rejects.toBeDefined()
    // An agent's own call (internal identity) must not change how long the owner gets to answer it.
    await expect(caller(trpc.createHeadlessContext("agent-tool")).setAskUserWait({ mode: "unlimited" })).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(await rpc.askUserWait()).toEqual({ mode: "continue-6h" })
    await rpc.setAskUserWait({ mode: "stop-6h" })
  })
})
