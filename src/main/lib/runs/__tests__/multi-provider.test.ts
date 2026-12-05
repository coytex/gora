/**
 * Codex, ACP engines, the project orchestrator and subagents on the durable
 * RunRegistry (server-runtime slice S12): one active run per sub-chat across
 * providers with today's supersede semantics, per-provider dedupe/CONFLICT
 * through `runs.start`, viewers that never abort, explicit cancel, headless
 * ownership and subagent lineage. Fake engines replace the adapters' `run`
 * through the shared pipeline's test seam and the subagent provider dispatch;
 * no provider, no network. better-sqlite3 is built for Electron's ABI, so run
 * this file with Electron's Node:
 *
 *   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron node_modules/vitest/vitest.mjs \
 *     run src/main/lib/runs/__tests__/multi-provider.test.ts
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { UIMessageChunk } from "../../claude/types"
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
type ClaudeModule = typeof import("../../trpc/routers/claude")
type CodexModule = typeof import("../../trpc/routers/codex")
type AcpModule = typeof import("../../trpc/routers/acp-engine")
type SubagentsModule = typeof import("../../trpc/routers/subagents")
type RunsRouterModule = typeof import("../../trpc/routers/runs")
type RunnerModule = typeof import("../../project-orchestrator/runner")
type BridgeModule = typeof import("../../project-orchestrator/subagent-bridge")
type ActivityRegistryModule = typeof import("../../subagents/activity-registry")
type TrpcModule = typeof import("../../trpc")
type RegistryModule = typeof import("../registry")
type Messages = typeof import("../../workspace-intelligence/sub-chat-messages")

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
const until = async (predicate: () => boolean, label: string) => {
  for (let i = 0; i < 400; i += 1) {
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

const abortedOr = (signal: AbortSignal, other: Promise<void>) =>
  Promise.race([
    other,
    new Promise<void>((resolve) => {
      if (signal.aborted) resolve()
      else signal.addEventListener("abort", () => resolve(), { once: true })
    }),
  ])

interface Subscription {
  chunks: any[]
  completed: boolean
  error: unknown
  unsubscribe(): void
}

function subscribeTo(observable: unknown, map: (value: any) => any = (value) => value): Subscription {
  const result: Subscription = { chunks: [], completed: false, error: null, unsubscribe: () => {} }
  const sub = (
    observable as {
      subscribe(observer: { next(c: any): void; error(e: unknown): void; complete(): void }): { unsubscribe(): void }
    }
  ).subscribe({
    next: (chunk) => {
      const mapped = map(chunk)
      if (mapped !== undefined) result.chunks.push(mapped)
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

const PROVIDERS = ["claude-code", "codex", "kimi", "cursor"] as const

describe.skipIf(!process.versions.electron)("durable runs across providers (fake engines)", () => {
  let profileRoot: string
  let db: Db
  let engine: EngineModule
  let claude: ClaudeModule
  let codex: CodexModule
  let acp: AcpModule
  let subagents: SubagentsModule
  let runsRouter: RunsRouterModule
  let runner: RunnerModule
  let bridge: BridgeModule
  let activity: ActivityRegistryModule
  let trpc: TrpcModule
  let registryModule: RegistryModule
  let messages: Messages
  const subChatId = "sub-chat-multi"
  const chatId = "chat-multi"
  const cwd = "/tmp/project-multi"

  const codexInput = (runId: string, prompt = "codex prompt") => ({
    subChatId,
    chatId,
    runId,
    prompt,
    cwd,
    mode: "agent" as const,
  })
  const acpInput = (runId: string, engine: "kimi" | "cursor" = "kimi", prompt = "acp prompt") => ({
    subChatId,
    chatId,
    runId,
    engine,
    prompt,
    cwd,
    mode: "agent" as const,
  })

  const sqlite = () => db.getSqlite()
  const readRun = (runId: string) =>
    sqlite().prepare("SELECT * FROM runs WHERE id = ?").get(runId) as Record<string, unknown> | undefined
  const runRows = () =>
    sqlite()
      .prepare("SELECT id, provider, target, status, error_text, parent_run_id FROM runs ORDER BY created_at, id")
      .all() as Array<{
      id: string
      provider: string
      target: string
      status: string
      error_text: string | null
      parent_run_id: string | null
    }>
  const readEvents = (runId: string) =>
    (
      sqlite().prepare("SELECT type FROM run_events WHERE run_id = ? ORDER BY seq").all(runId) as Array<{ type: string }>
    ).map((row) => row.type)
  const readSubChat = () =>
    sqlite().prepare("SELECT messages, stream_id FROM sub_chats WHERE id = ?").get(subChatId) as {
      messages: string
      stream_id: string | null
    }
  const transcript = () =>
    JSON.parse(readSubChat().messages) as Array<{ id: string; role: string; parts: any[]; metadata?: any }>

  const rendererContext = () => trpc.createLocalRendererContext({ getWindow: () => null, windowId: 1 })
  const runs = (ctx = rendererContext()) => runsRouter.runsRouter.createCaller(ctx)
  /** The renderer's wire: runs.start, then runs.attach; the subscription carries the run's events. */
  const startAndAttach = async (provider: "codex" | "kimi" | "cursor", input: Record<string, unknown>) => {
    const started = await runs().start({ provider, clientMessageId: `ui-${String(input.runId)}`, input } as never)
    const sub = subscribeTo(await runs().attach({ runId: started.runId, afterSeq: 0 }), (event) => (event.type === "event" ? event.event : undefined))
    return Object.assign(sub, { runId: started.runId })
  }
  const codexChat = (input: Record<string, unknown> = codexInput("run-codex")) => startAndAttach("codex", input)
  const acpChat = (input: Record<string, unknown> = acpInput("run-acp")) => {
    const { engine: provider, ...rest } = input as { engine: "kimi" | "cursor" }
    return startAndAttach(provider, rest)
  }
  const fakeEngine = (provider: string, run: (turn: EngineTurn<any, any>) => Promise<RunOutcome>) => engine.setEngineRunForTests(provider, run)

  const saveAssistant = (id: string, text: string) =>
    messages.appendSubChatMessages(sqlite(), {
      subChatId,
      messages: [{ id, role: "assistant", parts: [{ type: "text", text }] }],
    })

  beforeAll(async () => {
    profileRoot = mkdtempSync(join(tmpdir(), "gora-runs-multi-"))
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
    codex = await import("../../trpc/routers/codex")
    acp = await import("../../trpc/routers/acp-engine")
    subagents = await import("../../trpc/routers/subagents")
    runsRouter = await import("../../trpc/routers/runs")
    runner = await import("../../project-orchestrator/runner")
    bridge = await import("../../project-orchestrator/subagent-bridge")
    activity = await import("../../subagents/activity-registry")

    const now = new Date()
    db.getDatabase().insert(db.projects).values({ id: "project-multi", name: "P", path: cwd, createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.chats).values({ id: chatId, name: "C", projectId: "project-multi", createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.subChats).values({ id: subChatId, name: "S", chatId, messages: "[]", createdAt: now, updatedAt: now }).run()
  }, 60_000)

  afterAll(() => {
    for (const provider of PROVIDERS) engine.setEngineRunForTests(provider, null)
    subagents.setSubagentProviderRunnerForTests(null)
    registryModule.setRunRegistry(null)
    db.closeDatabase()
    rmSync(profileRoot, { recursive: true, force: true })
  })

  beforeEach(() => {
    registryModule.setRunRegistry(new registryModule.RunRegistry({ log: () => {} }))
    sqlite().prepare("UPDATE sub_chats SET messages = '[]', stream_id = NULL WHERE id = ?").run(subChatId)
    sqlite().prepare("DELETE FROM runs").run()
    availability.assertProviderAvailable.mockClear()
    availability.assertProviderAvailable.mockImplementation(async () => {})
    availability.secrets.cursorApiKey = "cursor-test-key"
    // Engines that never run: a test installs the fake it needs.
    const unexpected = async (): Promise<RunOutcome> => {
      throw new Error("engine not expected in this test")
    }
    for (const provider of PROVIDERS) fakeEngine(provider, unexpected)
    subagents.setSubagentProviderRunnerForTests(async () => {
      throw new Error("subagent runner not expected in this test")
    })
  })

  it("one active run per sub-chat across providers: a newer turn supersedes the running one", async () => {
    const codexGate = gate()
    const acpGate = gate()
    const signals: Record<string, AbortSignal> = {}
    fakeEngine("codex", async ({ input, run }) => {
      signals.codex = run.signal
      run.sink.emit({ type: "start" })
      await abortedOr(run.signal, codexGate.opened)
      saveAssistant("codex-partial", `partial for ${input.prompt}`)
      return { status: run.signal.aborted ? "cancelled" : "completed" }
    })
    fakeEngine("kimi", async (turn) => {
      signals.acp = turn.run.signal
      expect(turn.input.engine).toBe("kimi")
      // Codex is one of the ACP family now: the newer ACP turn takes its provider slot over.
      expect(turn.supersedesActiveRun).toBe(true)
      turn.run.sink.emit({ type: "start" })
      await abortedOr(turn.run.signal, acpGate.opened)
      saveAssistant("acp-answer", "kimi answer")
      return { status: turn.run.signal.aborted ? "cancelled" : "completed" }
    })

    const codexSub = await codexChat()
    await until(() => codexSub.chunks.length === 1, "codex first chunk")
    expect(codex.isCodexSubChatStreaming(subChatId)).toBe(true)
    expect(acp.isAcpEngineSubChatStreaming(subChatId)).toBe(false)
    expect(claude.isClaudeSubChatStreaming(subChatId)).toBe(false)
    expect(readSubChat().stream_id).toBe("run-codex") // the transport's runId is the run id
    expect(transcript().map((m) => [m.role, m.metadata?.provider])).toEqual([["user", "codex"]])

    const acpSub = await acpChat(acpInput("run-acp", "kimi", "kimi prompt"))
    await until(() => acpSub.chunks.length === 1, "acp first chunk")
    expect(signals.codex!.aborted).toBe(true)
    await until(() => codexSub.completed, "superseded codex stream completion")
    expect(codexSub.chunks.map((c) => c.type)).toEqual(["start", "finish"])
    expect(readRun("run-codex")).toMatchObject({ status: "cancelled", error_text: "Superseded by a newer message" })
    expect(codex.isCodexSubChatStreaming(subChatId)).toBe(false)
    expect(acp.isAcpEngineSubChatStreaming(subChatId)).toBe(true)
    expect(codex.hasActiveCodexStreams()).toBe(false)
    expect(acp.hasActiveAcpEngineStreams()).toBe(true)
    expect(readSubChat().stream_id).toBe("run-acp")
    // The ACP turn's user message was persisted at acceptance (synchronously);
    // the superseded Codex engine saved its partial message once it unwound.
    expect(transcript().map((m) => [m.role, m.metadata?.provider ?? m.id]).sort()).toEqual(
      [
        ["assistant", "codex-partial"],
        ["user", "codex"],
        ["user", "kimi"],
      ].sort(),
    )

    // A finished run's id never cancels the newer turn.
    expect(await runs().cancel({ runId: "run-codex" })).toEqual({ cancelled: false })
    expect(signals.acp!.aborted).toBe(false)

    acpGate.open()
    await until(() => acpSub.completed, "acp completion")
    expect(acpSub.chunks.map((c) => c.type)).toEqual(["start", "finish"])
    expect(readRun("run-acp")).toMatchObject({ provider: "kimi", target: "workspace", status: "completed" })
    expect(readSubChat().stream_id).toBeNull()
    expect(registryModule.getRunRegistry().isActive(subChatId)).toBe(false)
  })

  it("runs.start dedupes per provider, honours the transport run id and rejects a changed payload", async () => {
    const seenEngines: string[] = []
    fakeEngine("codex", async ({ input, run }) => {
      seenEngines.push("codex")
      run.sink.emit({ type: "start" })
      saveAssistant(`a-${run.runId}`, `answer to ${input.prompt}`)
      return { status: "completed" }
    })
    fakeEngine("kimi", async ({ input, run }) => {
      seenEngines.push(input.engine)
      run.sink.emit({ type: "start" })
      saveAssistant(`a-${run.runId}`, `answer to ${input.prompt}`)
      return { status: "completed" }
    })
    const caller = runs()

    const first = await caller.start({ provider: "codex", clientMessageId: "ui-1", input: codexInput("run-1") })
    expect(first).toMatchObject({ runId: "run-1", status: "accepted", lastSeq: 0, deduplicated: false })
    await registryModule.getRunRegistry().whenFinished("run-1")
    const again = await caller.start({ provider: "codex", clientMessageId: "ui-1", input: codexInput("run-1-retry") })
    expect(again).toMatchObject({ runId: "run-1", status: "completed", lastSeq: 2, deduplicated: true })
    await expect(
      caller.start({ provider: "codex", clientMessageId: "ui-1", input: codexInput("run-1", "changed") }),
    ).rejects.toMatchObject({ code: "CONFLICT" })

    const { engine: _engine, ...kimiInput } = acpInput("run-2", "kimi", "kimi prompt")
    const kimi = await caller.start({ provider: "kimi", clientMessageId: "ui-2", input: kimiInput })
    expect(kimi).toMatchObject({ runId: "run-2", status: "accepted", lastSeq: 0, deduplicated: false })
    await registryModule.getRunRegistry().whenFinished("run-2")
    expect(await caller.start({ provider: "kimi", clientMessageId: "ui-2", input: kimiInput })).toMatchObject({
      runId: "run-2",
      deduplicated: true,
    })
    expect(seenEngines).toEqual(["codex", "kimi"])
    expect(runRows().map((r) => [r.id, r.provider, r.status])).toEqual([
      ["run-1", "codex", "completed"],
      ["run-2", "kimi", "completed"],
    ])
    expect(transcript().filter((m) => m.role === "user")).toHaveLength(2)

    // A failure before acceptance persists nothing (as before).
    availability.secrets.cursorApiKey = undefined
    const { engine: _e2, ...cursorInput } = acpInput("run-3", "cursor")
    await expect(caller.start({ provider: "cursor", clientMessageId: "ui-3", input: cursorInput })).rejects.toThrow(
      "Cursor API key is not set for this engine.",
    )
    expect(runRows()).toHaveLength(2)
    expect(transcript().filter((m) => m.role === "user")).toHaveLength(2)
    expect(registryModule.getRunRegistry().listChildren("run-1")).toEqual([])
    expect(await caller.listActive({ parentRunId: "run-1" })).toEqual([])
  })

  it("a Codex resend reuses the trailing user message (text + inlined file contents) instead of appending", async () => {
    sqlite()
      .prepare("UPDATE sub_chats SET messages = ? WHERE id = ?")
      .run(
        JSON.stringify([
          {
            id: "initial",
            role: "user",
            parts: [
              { type: "text", text: "Review this" },
              { type: "file-content", filePath: "/p/a.ts", content: "const a = 1" },
            ],
          },
        ]),
        subChatId,
      )
    let seenUserMessageId: string | null = null
    fakeEngine("codex", async ({ run }) => {
      seenUserMessageId = run.userMessage?.id ?? null
      return { status: "completed" }
    })
    const prompt = "Review this\n--- a.ts ---\nconst a = 1"
    const started = await engine.startEngineRun(acp.acpAdapter, { ...codexInput("run-resend", prompt), engine: "codex" })
    await registryModule.getRunRegistry().whenFinished(started.runId)
    expect(seenUserMessageId).toBe("initial")
    expect(transcript().map((m) => m.id)).toEqual(["initial"])
  })

  it("a viewer unsubscribing never aborts a Codex or ACP run; the engine still saves its message", async () => {
    for (const provider of ["codex", "acp"] as const) {
      const g = gate()
      let signal: AbortSignal | null = null
      const fake = async ({ run }: EngineTurn<any, any>): Promise<RunOutcome> => {
        signal = run.signal
        run.sink.emit({ type: "start" })
        await g.opened
        run.sink.emit({ type: "finish-step" })
        saveAssistant(`late-${provider}`, "later")
        return { status: "completed" }
      }
      fakeEngine("codex", fake)
      fakeEngine("kimi", fake)

      const sub = provider === "codex" ? await codexChat(codexInput(`run-${provider}`)) : await acpChat(acpInput(`run-${provider}`))
      await until(() => sub.chunks.length === 1, `${provider} first chunk`)
      sub.unsubscribe()
      await tick()
      expect(signal!.aborted).toBe(false)
      expect(registryModule.getRunRegistry().isActive(subChatId)).toBe(true)

      g.open()
      const finished = await registryModule.getRunRegistry().whenFinished(`run-${provider}`)
      expect(finished.status).toBe("completed")
      expect(transcript().at(-1)?.id).toBe(`late-${provider}`)
      expect(sub.chunks.map((c) => c.type)).toEqual(["start"]) // detached: saw nothing more
      expect(sub.completed).toBe(false)
      expect(readEvents(`run-${provider}`)).toEqual(["start", "finish-step", "finish"])
    }
  })

  it("runs.cancel aborts the sub-chat's active run; partial parts are saved before finish", async () => {
    const partialSaver = async ({ input, run }: EngineTurn<any, any>): Promise<RunOutcome> => {
      run.sink.emit({ type: "text-start", id: "t" })
      run.sink.emit({ type: "text-delta", id: "t", delta: "partial" })
      await new Promise<void>((resolve) => run.signal.addEventListener("abort", () => resolve(), { once: true }))
      saveAssistant(`partial-${input.prompt}`, "partial")
      return { status: "cancelled" }
    }
    fakeEngine("codex", partialSaver)
    fakeEngine("kimi", partialSaver)
    const ctx = rendererContext()

    const codexSub = await codexChat(codexInput("run-c", "c"))
    await until(() => codexSub.chunks.length >= 1, "codex first chunk")
    let atFinish: { status: unknown; lastId: string | undefined } | null = null
    const codexFinishWatch = subscribeTo(await runs(ctx).attach({ runId: "run-c", afterSeq: 0 }))
    expect(await runs(ctx).cancel({ runId: "run-c" })).toEqual({ cancelled: true })
    await until(() => codexSub.completed && codexFinishWatch.completed, "codex cancel completion")
    const finishEvent = codexFinishWatch.chunks.find((e) => e.type === "event" && e.event.type === "finish")
    expect(finishEvent).toBeTruthy()
    atFinish = { status: readRun("run-c")?.status, lastId: transcript().at(-1)?.id }
    expect(atFinish).toEqual({ status: "cancelled", lastId: "partial-c" })
    expect(readRun("run-c")).toMatchObject({ status: "cancelled", error_text: "Cancelled by user" })
    expect(codexSub.chunks.map((c) => c.type)).toEqual(["text-start", "text-delta", "finish"])
    expect(await runs(ctx).cancel({ runId: "run-c" })).toEqual({ cancelled: false })

    const acpSub = await acpChat(acpInput("run-a", "kimi", "a"))
    await until(() => acpSub.chunks.length >= 1, "acp first chunk")
    expect(await runs(ctx).cancel({ runId: "run-a" })).toEqual({ cancelled: true })
    await until(() => acpSub.completed, "acp cancel completion")
    expect(readRun("run-a")).toMatchObject({ status: "cancelled", error_text: "Cancelled by user" })
    expect(transcript().at(-1)?.id).toBe("partial-a")
    expect(readSubChat().stream_id).toBeNull()

    // codex.cleanup cancels an active Codex run too (it used to abort the stream).
    const cleanupSub = await codexChat(codexInput("run-cleanup", "cleanup"))
    await until(() => cleanupSub.chunks.length >= 1, "codex first chunk")
    expect(await codex.codexRouter.createCaller(ctx).cleanup({ subChatId })).toEqual({ success: true })
    await until(() => cleanupSub.completed, "cleanup completion")
    expect(readRun("run-cleanup")?.status).toBe("cancelled")
  })

  it("a headless owner that goes away cancels the run it started", async () => {
    let signal: AbortSignal | null = null
    fakeEngine("kimi", async ({ run }) => {
      signal = run.signal
      run.sink.emit({ type: "start" })
      await new Promise<void>((resolve) => run.signal.addEventListener("abort", () => resolve(), { once: true }))
      return { status: "cancelled" }
    })
    const owner = new AbortController()
    const started = await engine.startEngineRun(acp.acpAdapter, acpInput("run-owned"), { signal: owner.signal })
    await until(() => readRun(started.runId)?.status === "running", "running")
    owner.abort()
    expect(signal!.aborted).toBe(true)
    const finished = await registryModule.getRunRegistry().whenFinished("run-owned")
    expect(finished).toMatchObject({ status: "cancelled", errorText: "Owner unsubscribed" })
  })

  it("abortAll* cancel every active run of their engines (shutdown path)", async () => {
    const waitForAbort = async ({ run }: EngineTurn<any, any>): Promise<RunOutcome> => {
      await new Promise<void>((resolve) => run.signal.addEventListener("abort", () => resolve(), { once: true }))
      return { status: "cancelled" }
    }
    fakeEngine("codex", waitForAbort)
    fakeEngine("kimi", waitForAbort)
    const codexSub = await codexChat(codexInput("run-shutdown-codex"))
    await until(() => readRun("run-shutdown-codex")?.status === "running", "codex running")
    acp.abortAllAcpEngineStreams() // not an ACP run: untouched
    expect(readRun("run-shutdown-codex")?.status).toBe("running")
    codex.abortAllCodexStreams()
    await until(() => codexSub.completed, "codex shutdown completion")
    expect(readRun("run-shutdown-codex")).toMatchObject({ status: "cancelled", error_text: "Runtime shutting down" })

    const acpSub = await acpChat(acpInput("run-shutdown-acp"))
    await until(() => readRun("run-shutdown-acp")?.status === "running", "acp running")
    codex.abortAllCodexStreams()
    expect(readRun("run-shutdown-acp")?.status).toBe("running")
    acp.abortAllAcpEngineStreams()
    await until(() => acpSub.completed, "acp shutdown completion")
    expect(readRun("run-shutdown-acp")).toMatchObject({ status: "cancelled", error_text: "Runtime shutting down" })
  })

  it("the project orchestrator starts a durable project-task run and its handle cancels it", async () => {
    const g = gate()
    fakeEngine("codex", async ({ input, run }) => {
      run.sink.emit({ type: "start" })
      await abortedOr(run.signal, g.opened)
      if (run.signal.aborted) return { status: "cancelled" }
      if (input.prompt === "fail") {
        return { status: "failed", errorText: "Provider crashed" }
      }
      saveAssistant("task-answer", "done")
      return { status: "completed" }
    })
    const chunks: string[] = []
    const handle = await runner.startEngineTurn({
      chatId,
      subChatId,
      prompt: "do the task",
      provider: "codex",
      mode: "agent",
      cwd,
      onChunk: (chunk) => chunks.push(chunk.type),
    })
    await until(() => chunks.length === 1, "first chunk")
    const [row] = runRows()
    expect(row).toMatchObject({ provider: "codex", target: "project-task", status: "running" })
    expect(registryModule.getRunRegistry().isActive(subChatId)).toBe(true)
    handle.cancel()
    expect(await handle.done).toEqual({ failed: true, errorText: "Cancelled", cancelled: true })
    expect(readRun(row.id)?.status).toBe("cancelled")
    expect(chunks).toEqual(["start", "finish"])

    // A completed turn and a failed one (status from the run record when no error chunk was streamed).
    g.open()
    const ok = await runner.startEngineTurn({ chatId, subChatId, prompt: "do it again", provider: "codex", mode: "agent", cwd })
    expect(await ok.done).toEqual({ failed: false, errorText: null })
    const failing = await runner.startEngineTurn({ chatId, subChatId, prompt: "fail", provider: "codex", mode: "agent", cwd })
    expect(await failing.done).toEqual({ failed: true, errorText: "Provider crashed" })
    expect(runRows().map((r) => r.status).sort()).toEqual(["cancelled", "completed", "failed"])
    expect(runRows().every((r) => r.target === "project-task")).toBe(true)
  })

  it("a Task-tool subagent is a durable child run recorded under its parent with lineage", async () => {
    const childGate = gate()
    const subagentCalls: Array<{ provider: string; prompt: string }> = []
    subagents.setSubagentProviderRunnerForTests(async (input, _signal, _ctx, emit, raw) => {
      subagentCalls.push({ provider: input.provider, prompt: input.prompt })
      raw?.({ type: "text-start", id: "t" })
      raw?.({ type: "text-delta", id: "t", delta: "child says hi" })
      emit({ type: "text-delta", text: "child says hi" })
      await childGate.opened
      raw?.({ type: "text-end", id: "t" })
    })
    const parentState: { authoritativeDuringChild?: boolean; streamIdDuringChild?: string | null; childText?: string } = {}
    fakeEngine("codex", async ({ input, run }) => {
      run.sink.emit({ type: "start" })
      const childPromise = bridge.runSubagentToText({
        provider: "claude-code",
        prompt: "explore the repo",
        cwd: input.cwd,
        mode: input.mode,
        signal: run.signal,
        parent: { runId: run.runId, subChatId: input.subChatId, chatId: input.chatId },
      })
      await until(() => registryModule.getRunRegistry().listChildren(run.runId).length === 1, "child run")
      parentState.authoritativeDuringChild = run.isAuthoritative()
      parentState.streamIdDuringChild = readSubChat().stream_id
      childGate.open()
      parentState.childText = await childPromise
      saveAssistant("parent-answer", `parent used: ${parentState.childText}`)
      return { status: "completed" }
    })

    const sub = await codexChat(codexInput("run-parent", "delegate"))
    await until(() => sub.completed, "parent completion")
    expect(parentState).toEqual({ authoritativeDuringChild: true, streamIdDuringChild: "run-parent", childText: "child says hi" })
    expect(subagentCalls).toEqual([{ provider: "claude-code", prompt: "explore the repo" }])

    const rows = runRows()
    expect(rows).toHaveLength(2)
    const parent = rows.find((r) => r.id === "run-parent")!
    const child = rows.find((r) => r.id !== "run-parent")!
    expect(parent).toMatchObject({ provider: "codex", target: "workspace", status: "completed", parent_run_id: null })
    expect(child).toMatchObject({ provider: "claude-code", target: "subagent", status: "completed", parent_run_id: "run-parent" })
    expect(readRun(child.id)).toMatchObject({ sub_chat_id: subChatId, chat_id: chatId })
    expect(registryModule.getRunRegistry().listChildren("run-parent").map((r) => r.id)).toEqual([child.id])
    expect(registryModule.getRunRegistry().get(child.id)?.parentRunId).toBe("run-parent")
    expect(readEvents(child.id)).toEqual(["text-start", "text-delta", "text-end", "finish"])
    // The child never touched the parent's transcript or stream pointer.
    expect(transcript().map((m) => m.id)).toEqual([expect.any(String), "parent-answer"])
    expect(readSubChat().stream_id).toBeNull()
    // The in-memory activity registry (subagents widget) carries the same lineage.
    const snapshot = activity.subagentActivityRegistry.get(child.id)
    expect(snapshot).toMatchObject({ status: "succeeded", parentRunId: "run-parent", parentChatId: chatId, provider: "claude-code" })
  })

  it("cancelling the parent run cancels its child subagent run", async () => {
    subagents.setSubagentProviderRunnerForTests(async (_input, signal, _ctx, emit, raw) => {
      raw?.({ type: "start" })
      emit({ type: "text-delta", text: "" })
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))
    })
    let childError: string | null = null
    fakeEngine("codex", async ({ input, run }) => {
      run.sink.emit({ type: "start" })
      try {
        await bridge.runSubagentToText({
          provider: "codex",
          prompt: "long child",
          cwd: input.cwd,
          signal: run.signal,
          parent: { runId: run.runId, subChatId: input.subChatId, chatId: input.chatId },
        })
      } catch (error) {
        childError = error instanceof Error ? error.message : String(error)
      }
      return { status: run.signal.aborted ? "cancelled" : "completed" }
    })
    const sub = await codexChat(codexInput("run-parent-2", "delegate"))
    await until(() => registryModule.getRunRegistry().listChildren("run-parent-2").length === 1, "child run")
    const [child] = registryModule.getRunRegistry().listChildren("run-parent-2")
    await until(() => readRun(child.id)?.status === "running", "child running")
    // The child is active but does not hold the sub-chat's slot: the parent does.
    expect(registryModule.getRunRegistry().activeForSubChat(subChatId)?.id).toBe("run-parent-2")
    expect(codex.hasActiveCodexStreams()).toBe(true)

    expect(await runs().cancel({ runId: "run-parent-2" })).toEqual({ cancelled: true })
    await until(() => sub.completed, "parent completion")
    expect(childError).toBe("Subagent cancelled")
    expect(readRun("run-parent-2")?.status).toBe("cancelled")
    await until(() => readRun(child.id)?.status === "cancelled", "child cancelled")
    expect(readRun(child.id)).toMatchObject({ status: "cancelled", parent_run_id: "run-parent-2" })
    expect(activity.subagentActivityRegistry.get(child.id)?.status).toBe("stopped")
  })

  it("managed Task replays the saved exact choice before discovery and conflicts on changed payload", async () => {
    const resolve = vi.fn(async (_input: unknown) => ({ provider: "acp:custom" as const, model: "vendor/model/high", source: "profile" as const, modelSource: "profile" as const, policyRevision: 3, catalog: { source: "configured" as const, stale: false } }))
    bridge.setManagedSubagentResolverForTests(resolve)
    const received: Array<{ provider: string; model?: string }> = []
    subagents.setSubagentProviderRunnerForTests(async (input, _signal, _ctx, _emit, raw) => {
      received.push({ provider: input.provider, model: input.model })
      raw?.({ type: "text-start", id: "managed-text" })
      raw?.({ type: "text-delta", id: "managed-text", delta: "managed result" })
      raw?.({ type: "text-end", id: "managed-text" })
    })
    let result: string[] = []
    let conflict = ""
    fakeEngine("codex", async ({ run }) => {
      const context = { provider: "codex", model: "parent/high", cwd, signal: run.signal, parent: { runId: run.runId, subChatId, chatId } }
      const task = { subagent_type: "explore", description: "inspect", prompt: "read only", idempotencyKey: "inspect-1" }
      result.push(await bridge.runManagedSubagentToText(task, context))
      resolve.mockRejectedValue(new Error("catalogue now unavailable"))
      result.push(await bridge.runManagedSubagentToText(task, context))
      try { await bridge.runManagedSubagentToText({ ...task, prompt: "changed" }, context) }
      catch (error) { conflict = String(error) }
      return { status: "completed" }
    })
    try {
      const sub = await codexChat(codexInput("managed-parent"))
      await until(() => sub.completed, "managed parent completion")
      expect(result).toEqual(["managed result", "managed result"])
      expect(resolve).toHaveBeenCalledTimes(1)
      expect(received).toEqual([{ provider: "acp:custom", model: "vendor/model/high" }])
      expect(conflict).toContain("different payload")
      const children = registryModule.getRunRegistry().listChildren("managed-parent")
      expect(children).toHaveLength(1)
      expect(registryModule.getRunRegistry().getInput(children[0].id)?.selection).toMatchObject({ provider: "acp:custom", model: "vendor/model/high", source: "profile", policyRevision: 3 })
      expect(runRows().filter(row => row.target === "subagent")).toHaveLength(1)
    } finally { bridge.setManagedSubagentResolverForTests(null) }
  })

  it("managed Task cancellation during discovery admits no child", async () => {
    const discovery = gate()
    const resolve = vi.fn(async (_input: unknown) => { await discovery.opened; return { provider: "codex" as const, model: "exact/high", source: "profile" as const, modelSource: "profile" as const, catalog: { source: "runtime" as const, stale: false } } })
    bridge.setManagedSubagentResolverForTests(resolve)
    let errorText = ""
    fakeEngine("codex", async ({ run }) => {
      try {
        await bridge.runManagedSubagentToText({ subagent_type: "explore", description: "inspect", prompt: "read only", idempotencyKey: "cancel-1" }, {
          provider: "codex", cwd, signal: run.signal, parent: { runId: run.runId, subChatId, chatId },
        })
      } catch (error) { errorText = String(error) }
      return { status: run.signal.aborted ? "cancelled" : "completed" }
    })
    try {
      const sub = await codexChat(codexInput("managed-cancel-parent"))
      await until(() => resolve.mock.calls.length === 1, "selection discovery")
      registryModule.getRunRegistry().cancel("managed-cancel-parent", "test cancellation")
      discovery.open()
      await until(() => sub.completed, "cancelled managed parent")
      expect(errorText).toContain("cancelled")
      expect(registryModule.getRunRegistry().listChildren("managed-cancel-parent")).toHaveLength(0)
    } finally { discovery.open(); bridge.setManagedSubagentResolverForTests(null) }
  })

  it("simultaneous retries admit one child and use the accepted parent's legacy snapshot", async () => {
    const discovery = gate()
    const selected = { provider: "codex" as const, model: "exact/high", source: "legacy-snapshot" as const, modelSource: "legacy-snapshot" as const, catalog: { source: "runtime" as const, stale: false } }
    const resolve = vi.fn(async (_input: unknown) => { await discovery.opened; return selected })
    bridge.setManagedSubagentResolverForTests(resolve)
    const runnerFake = vi.fn(async (_input, _signal, _ctx, _emit, raw) => {
      raw?.({ type: "text-start", id: "one" })
      raw?.({ type: "text-delta", id: "one", delta: "one child" })
      raw?.({ type: "text-end", id: "one" })
    })
    subagents.setSubagentProviderRunnerForTests(runnerFake)
    let result: string[] = []
    fakeEngine("codex", async ({ run }) => {
      const task = { subagent_type: "explore", description: "inspect", prompt: "read only", idempotencyKey: "same-invocation" }
      const context = { provider: "codex", cwd, signal: run.signal, parent: { runId: run.runId, subChatId, chatId } }
      const pending = [bridge.runManagedSubagentToText(task, context), bridge.runManagedSubagentToText(task, context)]
      await until(() => resolve.mock.calls.length === 2, "concurrent discoveries")
      discovery.open()
      result = await Promise.all(pending)
      return { status: "completed" }
    })
    const legacySubagentSelection = { profileKey: "local", provider: "codex", model: "exact/high" }
    try {
      const sub = await codexChat({ ...codexInput("concurrent-parent"), legacySubagentSelection })
      await until(() => sub.completed, "concurrent parent completion")
      expect(result).toEqual(["one child", "one child"])
      expect(runnerFake).toHaveBeenCalledTimes(1)
      expect(resolve.mock.calls[0][0]).toMatchObject({ legacySnapshot: legacySubagentSelection })
      expect(registryModule.getRunRegistry().listChildren("concurrent-parent")).toHaveLength(1)
      const [child] = registryModule.getRunRegistry().listChildren("concurrent-parent")
      expect(registryModule.getRunRegistry().getInput(child.id)?.legacySubagentSelection).toEqual(legacySubagentSelection)
    } finally { discovery.open(); bridge.setManagedSubagentResolverForTests(null) }
  })

  it("the real Claude child adapter forwards its exact model and installs managed delegation", async () => {
    // A shell API config (key, token or proxy) would win over the stored OAuth token.
    for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"]) vi.stubEnv(key, "")
    claudeSdk.query.mockImplementation(async function* () {})
    subagents.setSubagentProviderRunnerForTests(null)
    const parentGate = gate()
    const registry = registryModule.getRunRegistry()
    const parent = registry.start({ clientMessageId: "sdk-parent", runId: "sdk-parent", subChatId, chatId, target: "workspace", provider: "codex", input: {}, userMessage: null,
      engine: async () => { await parentGate.opened; return { status: "completed" } },
    })
    try {
      const child = subagents.startSubagentRun({ runId: "sdk-child", provider: "claude-code", model: "account/exact-alias", prompt: "fixture only", cwd, mode: "agent" }, { parentRunId: parent.runId, subChatId, chatId })
      expect((await registry.whenFinished(child.runId)).status).toBe("completed")
      expect(claudeSdk.query).toHaveBeenCalledTimes(1)
      const options = claudeSdk.query.mock.calls[0][0].options
      expect(options.model).toBe("account/exact-alias")
      expect(options.env.CLAUDE_CODE_OAUTH_TOKEN).toBe("fixture-active-gora-token")
      expect(options.env.CLAUDE_CONFIG_DIR).toContain("gora-managed-claude-")
      expect(options.settingSources).toEqual([])
      expect(options.persistSession).toBe(false)
      expect(options.disallowedTools).toEqual(["Task", "Agent"])
      expect(options.mcpServers["gora-subagents"].tools.map((tool: { name: string }) => tool.name)).toEqual([
        "private_file_task", "mac_status", "mac_request_access", "mac_command", "mac_result", "mac_delegate",
        "vault_disclosure_request", "vault_disclosed_list", "vault_disclosed_read",
        "preview_server", "preview_open", "preview_snapshot", "preview_screenshot", "preview_console", "preview_click", "preview_type", "preview_resize", "preview_highlight",
        "agent_processes", "server_status", "heavy_slot", "verify",
        "Task", "subagent_catalog", "subagent_recommend",
        "subagent_status", "subagent_stop", "subagent_send",
      ])
    } finally { parentGate.open(); await registry.whenFinished(parent.runId); vi.unstubAllEnvs() }
  })

  it("a Claude child SDK error is a failed durable child, never a successful partial result", async () => {
    claudeSdk.query.mockImplementation(async function* () { yield { type: "result", subtype: "error_during_execution", is_error: true, errors: ["fixture model unavailable"], session_id: "fixture" } })
    subagents.setSubagentProviderRunnerForTests(null)
    const child = subagents.startSubagentRun({ runId: "sdk-failed-child", provider: "claude-code", model: "exact-alias", prompt: "fixture only", cwd, mode: "agent" }, { subChatId, chatId })
    expect((await registryModule.getRunRegistry().whenFinished(child.runId)).status).toBe("failed")
  })
})
