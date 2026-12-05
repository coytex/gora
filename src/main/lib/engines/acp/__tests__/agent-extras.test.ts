/**
 * What a chat turn on an ACP engine tells the agent and what it does with the
 * agent's own turns, against a real agent process (fixtures/fake-acp-agent.mjs;
 * the provider library and the AI SDK are the real ones): the model the session
 * runs on, the context a resumed session is told again, the reply in the wrong
 * language, a turn the agent starts after its last answer and the idle agent.
 */
import Database from "better-sqlite3"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../../db/migrate"

let sqlite: Database.Database
vi.mock("../../../db", async (orig) => ({ ...(await orig<object>()), getSqlite: () => sqlite }))

const agentDir = mkdtempSync(join(tmpdir(), "gora-fake-acp-extras-"))
vi.mock("../../../custom-acp-agents", () => ({
  resolveCustomAcpAgent: (providerId: string) => ({
    providerId, label: "Fake agent", command: process.execPath,
    args: [resolve(import.meta.dirname, "fixtures/fake-acp-agent.mjs")],
    env: { FAKE_ACP_DIR: agentDir }, model: "",
  }),
}))
vi.mock("../../../agent-mcp/builtin-servers", () => ({ getBuiltinMcpServersForAcp: () => [] }))
vi.mock("../../../claude/env", () => ({ getClaudeShellEnvironment: () => ({}) }))
vi.mock("../../../agent-skills/superpowers", () => ({ buildSuperpowersGuide: () => "GUIDE" }))
vi.mock("../../../project-orchestrator/tools", () => ({ createProjectAcpTools: vi.fn(() => ({})) }))
const projectContext = { text: "" }
vi.mock("../../../project-orchestrator/context", () => ({ buildProjectTurnContext: vi.fn(async () => projectContext.text) }))
vi.mock("../../../project-orchestrator/task-reasoning", () => ({ taskChatReasoning: () => undefined }))
vi.mock("../../../life/mcp-server", () => ({ createLifeAcpTools: vi.fn(() => ({})), getAcpMcpToolTraceResolver: vi.fn(() => undefined) }))
vi.mock("../../../subagents/managed-tools", () => ({
  MANAGED_SUBAGENT_GUIDE: "MANAGED GUIDE",
  ULTRA_FANOUT_GUIDE: "FANOUT",
  prepareManagedAcpTools: vi.fn(async (provider: { initSession(): Promise<unknown> }) => { await provider.initSession(); return {} }),
}))
const activeRuns = new Set<string>()
vi.mock("../../../runs/registry", async (orig) => ({
  ...(await orig<object>()),
  getRunRegistry: () => ({ fail: () => undefined, providerSessions: () => new Map(), isActive: (subChatId: string) => activeRuns.has(subChatId) }),
}))
// A turn the agent starts on its own ends after 300 ms of silence (not 20 s).
vi.mock("../agent-turn-stream", async (orig) => {
  const real = await orig<typeof import("../agent-turn-stream")>()
  return { ...real, agentTurnStream: (provider: any, client: any, signal: AbortSignal) => real.agentTurnStream(provider, client, signal, { idleMs: 300 }) }
})

import { acpAdapter, setAgentTurnStarterForTests } from "../adapter"
import { getAcpEngineDefinition } from "../definitions"
import { cleanupSubChatProvider, subChatProviderSessionId } from "../provider"

const ENGINE = "acp:fake"
const tick = (ms = 10) => new Promise<void>((done) => setTimeout(done, ms))
const until = async <T>(read: () => T | undefined | null | false, label: string, ms = 8_000): Promise<T> => {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const value = read()
    if (value) return value
    await tick()
  }
  throw new Error(`timed out waiting for ${label}`)
}

const CJK = /[一-鿿]/

let chat = 0
const subChats = new Map<string, ReturnType<typeof subChat>>()
function subChat() {
  const subChatId = `sub-${++chat}`
  const messages: any[] = []
  let runs = 0
  const start = (prompt: string, extra: { model?: string; agentInitiated?: boolean } = {}) => {
    const runId = `${subChatId}-run-${++runs}`
    const user = { id: `${runId}-user`, role: "user", parts: [{ type: "text", text: prompt }], metadata: { provider: ENGINE } }
    messages.push(user)
    const abortController = new AbortController()
    const emitted: any[] = []
    const saves: Array<{ message: any; options: any }> = []
    const resolved: string[] = []
    const logs = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
    const turn = {
      input: { runId, engine: ENGINE, cwd: agentDir, chatId: "chat", subChatId, prompt, mode: "agent", ...(extra.agentInitiated ? { agentInitiated: true } : {}) },
      prepared: { secrets: {}, definition: getAcpEngineDefinition(ENGINE as any), resolvedModel: extra.model ?? "", engineModelId: extra.model ?? "" },
      run: {
        runId, subChatId, chatId: "chat", abortController, signal: abortController.signal,
        sink: { emit: (chunk: any) => { emitted.push(chunk); return true } }, userMessage: user, isAuthoritative: () => true,
        recordProviderSessionId: () => undefined,
        recordResolvedModel: (model: string) => { resolved.push(model) },
      },
      scope: { hub: false, document: false, cwd: agentDir },
      provider: ENGINE,
      documentPrompt: null,
      hub: null,
      supersedesActiveRun: false,
      log: logs,
      transcript: () => ({ messages: [...messages], history: messages.slice(0, -1), revision: 0, sessionId: null }),
      workspaceContext: async () => "",
      requireScope: () => {},
      requireActive: () => {},
      saveAssistantMessage: async (message: any, options: any) => {
        saves.push({ message, options })
        messages.push(message)
        return { persisted: true, interrupted: false }
      },
    } as any
    activeRuns.add(subChatId)
    const outcome = acpAdapter.run(turn).finally(() => activeRuns.delete(subChatId))
    const text = () => saves.flatMap((save) => save.message.parts).filter((part: any) => part.type === "text").map((part: any) => part.text).join("")
    const emittedText = () => emitted.filter((chunk) => chunk.type === "text-delta").map((chunk) => chunk.delta).join("")
    return { outcome, emitted, saves, resolved, logs, text, emittedText }
  }
  return { subChatId, messages, start }
}
const chats: string[] = []
const open = () => { const created = subChat(); chats.push(created.subChatId); subChats.set(created.subChatId, created); return created }

beforeEach(() => {
  sqlite = new Database(":memory:")
  migrateDatabase(sqlite, REPO_MIGRATIONS_DIR)
  projectContext.text = ""
  activeRuns.clear()
})
afterEach(async () => {
  setAgentTurnStarterForTests(null)
  delete process.env.GORA_ACP_IDLE_EVICT_MS
  await Promise.all(chats.splice(0).map((subChatId) => cleanupSubChatProvider(subChatId)))
  sqlite.close()
})
afterAll(() => rmSync(agentDir, { recursive: true, force: true }))

describe("the model the session runs on", { timeout: 30_000 }, () => {
  it("a cached session follows a changed model, and the model the agent reports is recorded on the run and the message", async () => {
    const c = open()
    const first = c.start("which-model", { model: "m-old" })
    await first.outcome
    expect(first.text()).toBe("model=m-old")
    expect(first.resolved).toEqual(["m-old"])

    // The same agent process, asked for another model: before the prompt the session is switched.
    const second = c.start("which-model", { model: "m-new" })
    await second.outcome
    expect(second.text()).toBe("model=m-new")
    expect(second.resolved).toEqual(["m-new"])
    expect(second.saves[0]!.message.metadata.model).toBe("m-new")
    expect(second.emitted.find((chunk) => chunk.type === "start").messageMetadata.model).toBe("m-new")
  })
})

describe("what a resumed session is told", { timeout: 30_000 }, () => {
  it("a new session gets the rules in its system prompt; a later turn gets a changed context once, and the language reminder every time", async () => {
    projectContext.text = "# Task ledger\nactive: T1"
    const c = open()
    const first = c.start("echo one")
    await first.outcome
    // The engine rule about background jobs reaches a new session (system prompt); no refresh block yet.
    expect(first.text()).toContain("Do not end a turn promising a later result from a background job")
    expect(first.text()).not.toContain("refreshes your instructions")

    const second = c.start("echo two")
    await second.outcome
    expect(second.text()).not.toContain("refreshes your instructions")
    expect(second.text()).toContain("Reply in the language of the owner's messages.")

    projectContext.text = "# Task ledger\nactive: T1, T2 (new)"
    const third = c.start("echo three")
    await third.outcome
    expect(third.text()).toContain("refreshes your instructions")
    expect(third.text()).toContain("T2 (new)")

    const fourth = c.start("echo four")
    await fourth.outcome
    expect(fourth.text()).not.toContain("T2 (new)")
  })

  it("a session that was not told (a resumed one the record does not know) gets the context at once", async () => {
    projectContext.text = "# Task ledger\nactive: T1"
    const c = open()
    await c.start("echo one").outcome
    // The record of what the session was told is lost (another session id): the next turn tells it again.
    sqlite.prepare("DELETE FROM hub_runtime WHERE key LIKE 'acp_turn_context:%'").run()
    const next = c.start("echo two")
    await next.outcome
    expect(next.text()).toContain("active: T1")
  })

  it("after another engine answered, the new session gets the conversation it did not see", async () => {
    const c = open()
    c.messages.push(
      { id: "u0", role: "user", parts: [{ type: "text", text: "почини сборку" }], metadata: { provider: "claude-code" } },
      { id: "a0", role: "assistant", parts: [{ type: "text", text: "Починил сборку в build.ts" }], metadata: { provider: "claude-code", sessionId: "claude-session" } },
    )
    const turn = c.start("echo continue")
    await turn.outcome
    expect(turn.text()).toContain("a conversation your session did not see")
    expect(turn.text()).toContain("Починил сборку в build.ts")
    expect(turn.text()).toContain("Owner: почини сборку")
  })
})

describe("a reply in the wrong language", { timeout: 30_000 }, () => {
  it("a Chinese reply to an owner who writes Latin never reaches the chat: the turn runs once more and only the corrected answer is kept", async () => {
    const c = open()
    const turn = c.start("zh-reply please")
    await turn.outcome
    expect(CJK.test(turn.emittedText())).toBe(false)
    expect(turn.emittedText()).toContain("Corrected")
    expect(turn.saves).toHaveLength(1)
    expect(turn.text()).toBe("Corrected: the answer in the owner's language.")
    expect(CJK.test(JSON.stringify(turn.saves[0]!.message))).toBe(false)
    expect(turn.logs.warn).toHaveBeenCalledWith(expect.stringContaining("replied in Chinese"))
    // One message: the retry goes on in the message the first try started.
    const ids = new Set(turn.emitted.filter((chunk) => chunk.type === "start").map((chunk) => chunk.messageId))
    expect(ids.size).toBe(1)
    expect(turn.saves[0]!.message.id).toBe([...ids][0])
  })

  it("an owner who writes Chinese gets Chinese", async () => {
    const c = open()
    const turn = c.start("zh-reply 请用中文回答我的问题")
    await turn.outcome
    expect(turn.text()).toContain("这是一个用来测试语言检查的")
    expect(turn.logs.warn).not.toHaveBeenCalledWith(expect.stringContaining("replied in Chinese"))
  })
})

describe("a turn the agent starts itself", { timeout: 30_000 }, () => {
  it("is followed by a run of the sub-chat: what the agent did and said after its last answer reaches the chat", async () => {
    const c = open()
    const followed: Array<ReturnType<typeof c.start>> = []
    setAgentTurnStarterForTests(async (_adapter, rawInput: any, options: any) => {
      expect(rawInput).toMatchObject({ subChatId: c.subChatId, agentInitiated: true })
      // A system-started run never takes the chat from the owner's message that starts at the same moment.
      expect(options).toMatchObject({ onlyIfIdle: true })
      expect(rawInput.prompt).toContain("[Background activity")
      followed.push(subChats.get(rawInput.subChatId)!.start(rawInput.prompt, { agentInitiated: true }))
      return { runId: rawInput.runId } as any
    })
    const first = c.start("background job please")
    await first.outcome
    expect(first.text()).toBe("started")

    const run = await until(() => followed[0], "the run that follows the agent's own turn")
    await run.outcome
    expect(run.text()).toBe("report from background")
    const message = run.saves[0]!.message
    expect(message.parts.some((part: any) => String(part.type).startsWith("tool-") || part.type === "dynamic-tool")).toBe(true)
    expect(message.metadata.agentInitiated).toBe(true)
    // Nothing was asked of the agent for it: still the same session, the same process.
    expect(subChatProviderSessionId(c.subChatId)).toBeTruthy()
    expect(followed).toHaveLength(1)
  })

  it("an agent that reports again and again gets one run per interval: the second report waits and is not dropped", async () => {
    process.env.GORA_ACP_AGENT_TURN_MIN_MS = "2500"
    try {
      const c = open()
      const startedAt: number[] = []
      const followed: Array<ReturnType<typeof c.start>> = []
      setAgentTurnStarterForTests(async (_adapter, rawInput: any) => {
        startedAt.push(Date.now())
        followed.push(subChats.get(rawInput.subChatId)!.start(rawInput.prompt, { agentInitiated: true }))
        return { runId: rawInput.runId } as any
      })
      await c.start("background job please").outcome
      const first = await until(() => followed[0], "the first follow-up run")
      await first.outcome
      // The agent reports again, soon after the first follow-up run: it is held back, then shown.
      await c.start("background job again").outcome
      const second = await until(() => followed[1], "the second follow-up run", 8_000)
      await second.outcome
      expect(startedAt[1]! - startedAt[0]!).toBeGreaterThanOrEqual(2_000)
      expect(second.text()).toBe("report from background")
    } finally {
      delete process.env.GORA_ACP_AGENT_TURN_MIN_MS
    }
  })

  it("is not followed while a run of the sub-chat is active", async () => {
    const c = open()
    const starter = vi.fn(async () => ({ runId: "x" } as any))
    setAgentTurnStarterForTests(starter)
    const first = c.start("background job please")
    await first.outcome
    activeRuns.add(c.subChatId)
    await tick(900)
    expect(starter).not.toHaveBeenCalled()
  })
})

describe("an idle agent", { timeout: 30_000 }, () => {
  it("is closed after the idle period and resumes its session on the next turn", async () => {
    process.env.GORA_ACP_IDLE_EVICT_MS = "300"
    const c = open()
    const first = c.start("echo one")
    await first.outcome
    const session = subChatProviderSessionId(c.subChatId)!
    expect(session).toBeTruthy()
    await until(() => subChatProviderSessionId(c.subChatId) === null, "the idle agent to be closed")

    // The session id is in the saved answer's metadata: the next turn loads it.
    c.messages[c.messages.length - 1]!.metadata = { ...c.messages[c.messages.length - 1]!.metadata, provider: ENGINE, sessionId: session }
    const second = c.start("echo two")
    await second.outcome
    expect(subChatProviderSessionId(c.subChatId)).toBe(session)
  })

  it("is kept while a run of its sub-chat is active", async () => {
    process.env.GORA_ACP_IDLE_EVICT_MS = "200"
    const c = open()
    await c.start("echo one").outcome
    activeRuns.add(c.subChatId)
    await tick(700)
    expect(subChatProviderSessionId(c.subChatId)).toBeTruthy()
    activeRuns.delete(c.subChatId)
    await until(() => subChatProviderSessionId(c.subChatId) === null, "the agent to be closed once idle")
  })
})
