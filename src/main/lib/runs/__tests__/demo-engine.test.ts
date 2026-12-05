/**
 * Demo mode (GORA_DEMO=1) on the shared engine pipeline: every chat turn of
 * every engine is accepted without the adapter's prepare (availability checks
 * spawn provider CLIs) and answered by the canned engine through the normal
 * run/message path; subagent children get a canned result. No adapter, spawn
 * or fetch is reached. With the flag off the adapter runs as before.
 * better-sqlite3 is built for Electron's ABI, so run it through `npm test`.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { UIMessageChunk } from "../../claude/types"
import type { EngineAdapter } from "../engine"

const spawned = vi.hoisted(() => ({ calls: [] as string[] }))
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>()
  const record = (name: string) => (...args: unknown[]) => {
    spawned.calls.push(`${name}:${String(args[0])}`)
    throw new Error(`${name} blocked in this test`)
  }
  return { ...actual, spawn: record("spawn"), execFile: record("execFile"), execSync: record("execSync"), execFileSync: record("execFileSync") }
})

vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => [], fromId: () => null },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => "" },
}))

const availability = vi.hoisted(() => ({
  assertProviderAvailable: vi.fn(async (_provider: string) => ({}) as any),
  getProviderRuntimeSecrets: vi.fn(async () => ({})),
}))
vi.mock("../../provider-availability", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../provider-availability")>()),
  assertProviderAvailable: availability.assertProviderAvailable,
  getProviderRuntimeSecrets: availability.getProviderRuntimeSecrets,
}))

vi.setConfig({ testTimeout: 30_000 })

type Db = typeof import("../../db")
type EngineModule = typeof import("../engine")
type RegistryModule = typeof import("../registry")
type DemoModule = typeof import("../../demo")

describe.skipIf(!process.versions.electron)("demo mode on the engine pipeline", () => {
  let profileRoot: string
  let db: Db
  let engine: EngineModule
  let registryModule: RegistryModule
  let demo: DemoModule
  const fetchSpy = vi.fn(async () => { throw new Error("network in a test") })
  const chatId = "chat-demo"
  const subChatId = "sub-demo"

  const transcript = () => JSON.parse(
    (db.getSqlite().prepare("SELECT messages FROM sub_chats WHERE id = ?").get(subChatId) as { messages: string }).messages,
  ) as Array<{ id: string; role: string; parts: any[]; metadata?: any }>
  const runRow = (id: string) => db.getSqlite().prepare("SELECT status, provider FROM runs WHERE id = ?").get(id) as { status: string; provider: string }

  /** Start a turn and collect its events until the run is finished. */
  const runTurn = async (adapter: EngineAdapter<any, any>, input: Record<string, unknown>) => {
    const started = await engine.startEngineRun(adapter, { subChatId, chatId, prompt: "Show me the plan", cwd: "/tmp/project", mode: "agent", ...input })
    const chunks: UIMessageChunk[] = []
    const attachment = registryModule.getRunRegistry().attach(started.runId, 0, {
      next: (event) => { if (event.type === "event") chunks.push(event.event as UIMessageChunk) },
      complete: () => {},
    })
    const record = await registryModule.getRunRegistry().whenFinished(started.runId)
    attachment.detach()
    return { runId: started.runId, record, chunks }
  }

  const fakeAdapter = (): EngineAdapter<any, any> & { prepare: ReturnType<typeof vi.fn>; run: ReturnType<typeof vi.fn>; runChild: ReturnType<typeof vi.fn> } => ({
    id: "fake",
    inputSchema: { parse: (value: unknown) => value } as any,
    providerOf: () => "claude-code",
    ownsProvider: (provider) => provider === "claude-code",
    cwdSource: "client",
    supportsLockedTurns: false,
    workspaceEngine: null,
    prepare: vi.fn(async () => ({ prepared: true })),
    run: vi.fn(async (turn: any) => {
      await turn.saveAssistantMessage({ id: crypto.randomUUID(), role: "assistant", parts: [{ type: "text", text: "real provider" }] }, { successful: true })
      return { status: "completed" as const }
    }),
    runChild: vi.fn(async () => {}),
  })

  beforeAll(async () => {
    profileRoot = mkdtempSync(join(tmpdir(), "gora-demo-engine-"))
    const { installRuntime } = await import("../../../runtime")
    const { createTestRuntime } = await import("../../../runtime/testing")
    installRuntime(createTestRuntime({ profileRoot }))
    db = await import("../../db")
    db.initDatabase()
    registryModule = await import("../registry")
    engine = await import("../engine")
    demo = await import("../../demo")
    const now = new Date()
    db.getDatabase().insert(db.projects).values({ id: "project-demo", name: "P", path: "/tmp/project", createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.chats).values({ id: chatId, name: "C", projectId: "project-demo", createdAt: now, updatedAt: now }).run()
    db.getDatabase().insert(db.subChats).values({ id: subChatId, name: "S", chatId, messages: "[]", createdAt: now, updatedAt: now }).run()
  })

  afterAll(() => {
    registryModule.setRunRegistry(null)
    db.closeDatabase()
    rmSync(profileRoot, { recursive: true, force: true })
  })

  beforeEach(() => {
    registryModule.setRunRegistry(new registryModule.RunRegistry({ log: () => {} }))
    db.getSqlite().prepare("UPDATE sub_chats SET messages = '[]', stream_id = NULL WHERE id = ?").run(subChatId)
    db.getSqlite().prepare("DELETE FROM runs").run()
    availability.assertProviderAvailable.mockClear()
    availability.getProviderRuntimeSecrets.mockClear()
    spawned.calls = []
    fetchSpy.mockClear()
    vi.stubGlobal("fetch", fetchSpy)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("flag off: the adapter prepares and runs the turn", async () => {
    vi.stubEnv("GORA_DEMO", "")
    const adapter = fakeAdapter()
    const { record } = await runTurn(adapter, { model: "sonnet" })
    expect(record.status).toBe("completed")
    expect(adapter.prepare).toHaveBeenCalledTimes(1)
    expect(adapter.run).toHaveBeenCalledTimes(1)
    expect(transcript().map((message) => message.parts[0].text)).toEqual(["Show me the plan", "real provider"])
  })

  it("demo: the adapter is never reached and the canned reply is a normal finished message", async () => {
    vi.stubEnv("GORA_DEMO", "1")
    const adapter = fakeAdapter()
    const { runId, record, chunks } = await runTurn(adapter, { model: "sonnet" })
    expect(adapter.prepare).not.toHaveBeenCalled()
    expect(adapter.run).not.toHaveBeenCalled()
    expect(record.status).toBe("completed")
    expect(runRow(runId).status).toBe("completed")

    const types = chunks.map((chunk) => chunk.type)
    expect(types[0]).toBe("start")
    expect(types.slice(1, 3)).toEqual(["start-step", "text-start"])
    expect(types.slice(-3)).toEqual(["text-end", "finish-step", "finish"])
    const streamed = chunks.filter((chunk): chunk is Extract<UIMessageChunk, { type: "text-delta" }> => chunk.type === "text-delta").map((chunk) => chunk.delta).join("")
    expect(streamed).toBe(demo.DEMO_ASSISTANT_REPLY)

    const saved = transcript()
    expect(saved.map((message) => message.role)).toEqual(["user", "assistant"])
    expect(saved[0].metadata).toEqual({ provider: "claude-code", model: "sonnet", createdAt: expect.any(Number) })
    expect(saved[1].parts).toEqual([{ type: "text", text: demo.DEMO_ASSISTANT_REPLY }])
    expect(saved[1].id).toBe((chunks[0] as { messageId?: string }).messageId)
    expect(saved[1].metadata).toMatchObject({ provider: "claude-code", model: "sonnet", resultSubtype: "success", demo: true })
  })

  it("demo: Claude, Codex, Kimi and OpenAI-compatible turns never spawn, fetch or check a provider", async () => {
    vi.stubEnv("GORA_DEMO", "1")
    const { claudeAdapter } = await import("../../engines/claude/adapter")
    const { acpAdapter } = await import("../../engines/acp/adapter")
    const { openaiCompatibleAdapter } = await import("../../openai-compatible/chat")
    const turns: Array<[EngineAdapter<any, any>, Record<string, unknown>, string]> = [
      [claudeAdapter, { model: "opus" }, "claude-code"],
      [acpAdapter, { runId: crypto.randomUUID(), engine: "codex", model: "gpt-5.3-codex/high" }, "codex"],
      [acpAdapter, { runId: crypto.randomUUID(), engine: "kimi" }, "kimi"],
      [openaiCompatibleAdapter, { runId: crypto.randomUUID(), userMessageId: crypto.randomUUID(), providerId: "openai:local", model: "qwen" }, "openai:local"],
    ]
    for (const [adapter, input, provider] of turns) {
      const prepare = vi.spyOn(adapter, "prepare")
      const run = vi.spyOn(adapter, "run")
      const { runId, record } = await runTurn(adapter, input)
      expect(record.status, provider).toBe("completed")
      expect(runRow(runId).provider).toBe(provider)
      expect(prepare).not.toHaveBeenCalled()
      expect(run).not.toHaveBeenCalled()
    }
    const replies = transcript().filter((message) => message.role === "assistant").map((message) => message.parts[0].text)
    expect(replies).toEqual(turns.map(() => demo.DEMO_ASSISTANT_REPLY))
    expect(availability.assertProviderAvailable).not.toHaveBeenCalled()
    expect(availability.getProviderRuntimeSecrets).not.toHaveBeenCalled()
    expect(spawned.calls).toEqual([])
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("demo: each engine's own run() (the backup guard) answers canned without spawning or fetching", async () => {
    vi.stubEnv("GORA_DEMO", "1")
    const { claudeAdapter } = await import("../../engines/claude/adapter")
    const { acpAdapter } = await import("../../engines/acp/adapter")
    const { openaiCompatibleAdapter } = await import("../../openai-compatible/chat")
    const engines: Array<[EngineAdapter<any, any>, Record<string, unknown>, string]> = [
      [claudeAdapter, { model: "opus" }, "claude-code"],
      [acpAdapter, { runId: crypto.randomUUID(), engine: "codex", model: "gpt-5.3-codex/high" }, "codex"],
      [openaiCompatibleAdapter, { runId: crypto.randomUUID(), userMessageId: crypto.randomUUID(), providerId: "openai:local", model: "qwen" }, "openai:local"],
    ]
    for (const [adapter, extra, provider] of engines) {
      const chunks: UIMessageChunk[] = []
      const saveAssistantMessage = vi.fn(async (..._args: unknown[]) => ({ persisted: true, interrupted: false }))
      const abortController = new AbortController()
      const refuse = (what: string) => () => { throw new Error(`${what} must not be used by the demo turn`) }
      const input = { subChatId, chatId, prompt: "Hello", cwd: "/tmp/project", mode: "agent", ...extra }
      const turn = {
        input,
        prepared: {},
        run: {
          runId: crypto.randomUUID(), subChatId, chatId, abortController, signal: abortController.signal,
          sink: { emit: (chunk: UIMessageChunk) => { chunks.push(chunk); return true }, flush: () => {} },
          userMessage: null, isAuthoritative: () => true,
        },
        scope: {},
        provider,
        documentPrompt: null,
        hub: null,
        supersedesActiveRun: false,
        log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
        transcript: refuse("transcript"),
        workspaceContext: refuse("workspaceContext"),
        requireScope: () => {},
        requireActive: () => {},
        saveAssistantMessage,
      }
      const outcome = await adapter.run(turn as any)
      expect(outcome.status, provider).toBe("completed")
      expect(outcome.providerSessionId, provider).toBeNull()
      expect(chunks.map((chunk) => chunk.type).slice(0, 3), provider).toEqual(["start", "start-step", "text-start"])
      expect(chunks.filter((chunk) => chunk.type === "text-delta").map((chunk) => (chunk as { delta: string }).delta).join(""), provider)
        .toBe(demo.DEMO_ASSISTANT_REPLY)
      expect(saveAssistantMessage, provider).toHaveBeenCalledTimes(1)
      const [message, options] = saveAssistantMessage.mock.calls[0] as [any, any]
      expect(message.parts, provider).toEqual([{ type: "text", text: demo.DEMO_ASSISTANT_REPLY }])
      expect(message.metadata, provider).toMatchObject({ provider, demo: true, resultSubtype: "success" })
      expect(options, provider).toEqual({ successful: true })
    }
    expect(availability.assertProviderAvailable).not.toHaveBeenCalled()
    expect(availability.getProviderRuntimeSecrets).not.toHaveBeenCalled()
    expect(spawned.calls).toEqual([])
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("demo: a cancelled turn ends cancelled without a reply", async () => {
    vi.stubEnv("GORA_DEMO", "1")
    const started = await engine.startEngineRun(fakeAdapter(), { subChatId, chatId, prompt: "stop", cwd: "/tmp/project", mode: "agent" })
    registryModule.getRunRegistry().cancel(started.runId, "test")
    const record = await registryModule.getRunRegistry().whenFinished(started.runId)
    expect(record.status).toBe("cancelled")
    expect(transcript().map((message) => message.role)).toEqual(["user"])
  })

  it("demo: subagent children get a canned result and never reach a provider", async () => {
    vi.stubEnv("GORA_DEMO", "1")
    const { claudeAdapter } = await import("../../engines/claude/adapter")
    const { acpAdapter } = await import("../../engines/acp/adapter")
    const claudeChild = vi.spyOn(claudeAdapter, "runChild")
    const acpChild = vi.spyOn(acpAdapter, "runChild")
    const { runProviderSubagent } = await import("../../trpc/routers/subagents")
    for (const provider of ["claude-code", "codex"]) {
      const mapped: any[] = []
      const raw: UIMessageChunk[] = []
      await runProviderSubagent({ runId: crypto.randomUUID(), provider, prompt: "do it", cwd: "/tmp/project", mode: "agent" } as any,
        new AbortController().signal, { toolNameById: new Map() }, (chunk) => mapped.push(chunk), (chunk) => raw.push(chunk))
      expect(mapped.map((chunk) => chunk.text).join("")).toBe(demo.DEMO_SUBAGENT_REPLY)
      expect(raw.map((chunk) => chunk.type)).toEqual(["text-start", ...raw.slice(1, -1).map(() => "text-delta"), "text-end"])
    }
    expect(claudeChild).not.toHaveBeenCalled()
    expect(acpChild).not.toHaveBeenCalled()

    // The adapters' own child runs are demo-safe too (belt).
    claudeChild.mockRestore()
    acpChild.mockRestore()
    for (const adapter of [claudeAdapter, acpAdapter]) {
      const emitted: UIMessageChunk[] = []
      await adapter.runChild!({ input: { runId: "r", provider: adapter === claudeAdapter ? "claude-code" : "codex", prompt: "p", cwd: "/tmp/project", mode: "agent" },
        signal: new AbortController().signal, emit: (chunk) => emitted.push(chunk), log: { debug() {}, info() {}, warn() {}, error() {} } })
      expect(emitted.some((chunk) => chunk.type === "text-delta")).toBe(true)
    }
    expect(availability.assertProviderAvailable).not.toHaveBeenCalled()
    expect(spawned.calls).toEqual([])
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
