/**
 * A launch that pins the model (`--model X`) starts the agent's session on it. Qwen Code lists that model
 * as `$runtime|openai|X(openai)`, so switching the session to the plain `X` failed with "Model X is not
 * available" before any turn started (custom agent «LFM2.5 8B (сервер, Qwen Code)», Nov 11). The pinned
 * model is no longer switched to, and the message records the plain id.
 */
import Database from "better-sqlite3"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../../db/migrate"

let sqlite: Database.Database
vi.mock("../../../db", async (orig) => ({ ...(await orig<object>()), getSqlite: () => sqlite }))

const agentDir = mkdtempSync(join(tmpdir(), "gora-wire-model-"))
const fixture = resolve(import.meta.dirname, "fixtures/fake-acp-agent.mjs")
const agentConfig = { args: [fixture, "--model", "m-pinned"], model: "m-pinned", env: {} as Record<string, string> }
vi.mock("../../../custom-acp-agents", () => ({
  resolveCustomAcpAgent: (providerId: string) => ({
    providerId, label: "Pinned agent", command: process.execPath, args: agentConfig.args,
    env: { FAKE_ACP_DIR: agentDir, FAKE_ACP_RUNTIME_MODEL: "m-pinned", FAKE_ACP_MODELS: "m-pinned", ...agentConfig.env }, model: agentConfig.model,
  }),
}))
vi.mock("../../../agent-mcp/builtin-servers", () => ({ getBuiltinMcpServersForAcp: () => [] }))
vi.mock("../../../claude/env", () => ({ getClaudeShellEnvironment: () => ({}) }))
vi.mock("../../../agent-skills/superpowers", () => ({ buildSuperpowersGuide: () => "GUIDE" }))
vi.mock("../../../project-orchestrator/tools", () => ({ createProjectAcpTools: vi.fn(() => ({})) }))
vi.mock("../../../project-orchestrator/context", () => ({ buildProjectTurnContext: vi.fn(async () => "") }))
vi.mock("../../../project-orchestrator/task-reasoning", () => ({ taskChatReasoning: () => undefined }))
vi.mock("../../../life/mcp-server", () => ({ createLifeAcpTools: vi.fn(() => ({})), getAcpMcpToolTraceResolver: vi.fn(() => undefined) }))
vi.mock("../../../subagents/managed-tools", () => ({
  MANAGED_SUBAGENT_GUIDE: "MANAGED GUIDE",
  ULTRA_FANOUT_GUIDE: "FANOUT",
  // Like the real one: the wire model id is set on the provider before the session opens.
  prepareManagedAcpTools: vi.fn(async (provider: { languageModel(id?: string): unknown; initSession(): Promise<unknown> }, _context: unknown, _tools: unknown, wireModelId?: string) => {
    provider.languageModel(wireModelId)
    await provider.initSession()
    return {}
  }),
}))
vi.mock("../../../runs/registry", async (orig) => ({
  ...(await orig<object>()),
  getRunRegistry: () => ({ fail: () => true, providerSessions: () => new Map() }),
}))

import { acpAdapter } from "../adapter"
import { engineHooks, getAcpEngineDefinition, launchPinnedModel, resolveAcpModel } from "../definitions"
import { cleanupSubChatProvider } from "../provider"
import { plainAcpModelId } from "../session-model"

const ENGINE = "acp:pinned"

describe("launchPinnedModel", () => {
  it("reads --model and -m in both forms", () => {
    expect(launchPinnedModel(["-y", "pkg", "--acp", "--model", "lfm2.5-8b-a1b-hermes"])).toBe("lfm2.5-8b-a1b-hermes")
    expect(launchPinnedModel(["--model=qwen3"])).toBe("qwen3")
    expect(launchPinnedModel(["-m", "x"])).toBe("x")
    expect(launchPinnedModel(["-m=y"])).toBe("y")
  })
  it("is null without a pin or with a dangling flag", () => {
    expect(launchPinnedModel(["--acp", "--auth-type", "openai"])).toBeNull()
    expect(launchPinnedModel(["--model"])).toBeNull()
    expect(launchPinnedModel([])).toBeNull()
  })
})

describe("plainAcpModelId", () => {
  it("unwraps Qwen Code's runtime model id and leaves every other id alone", () => {
    expect(plainAcpModelId("$runtime|openai|lfm2.5-8b-a1b-hermes(openai)")).toBe("lfm2.5-8b-a1b-hermes")
    expect(plainAcpModelId("$runtime|openai|org/model:7b(openai)")).toBe("org/model:7b")
    expect(plainAcpModelId("kimi-k2")).toBe("kimi-k2")
    expect(plainAcpModelId("")).toBe("")
    expect(plainAcpModelId(null)).toBeNull()
  })
})

describe("the wire model of a custom agent", () => {
  beforeEach(() => { agentConfig.args = [fixture, "--model", "m-pinned"]; agentConfig.model = "m-pinned" })

  it("is empty for the model the launch pins and the id itself for any other", () => {
    const definition = getAcpEngineDefinition(ENGINE as any)
    expect(engineHooks.wireModelId(definition, "m-pinned")).toBe("")
    expect(engineHooks.wireModelId(definition, "m-other")).toBe("m-other")
    // The model of the turn is still the plain id (what the run and the message record).
    expect(resolveAcpModel(ENGINE as any, "m-pinned", {} as any).engineModelId).toBe("m-pinned")
    expect(resolveAcpModel(ENGINE as any, "auto", {} as any).engineModelId).toBe("m-pinned")
  })

  it("is unchanged for an agent that does not pin its model", () => {
    agentConfig.args = [fixture]
    expect(engineHooks.wireModelId(getAcpEngineDefinition(ENGINE as any), "m-pinned")).toBe("m-pinned")
  })
})

describe("a turn on an agent whose launch pins the model (Qwen Code style session)", { timeout: 30_000 }, () => {
  const chats: string[] = []
  beforeEach(() => {
    sqlite = new Database(":memory:")
    migrateDatabase(sqlite, REPO_MIGRATIONS_DIR)
    agentConfig.args = [fixture, "--model", "m-pinned"]
    agentConfig.model = "m-pinned"
  })
  afterEach(async () => {
    await Promise.all(chats.splice(0).map((subChatId) => cleanupSubChatProvider(subChatId)))
    sqlite.close()
  })
  afterAll(() => rmSync(agentDir, { recursive: true, force: true }))

  const runTurn = (prompt: string, model = "m-pinned") => {
    const subChatId = `sub-wire-${chats.length + 1}`
    chats.push(subChatId)
    const user = { id: `${subChatId}-user`, role: "user", parts: [{ type: "text", text: prompt }], metadata: { provider: ENGINE } }
    const abortController = new AbortController()
    const emitted: any[] = []
    const saves: any[] = []
    const { resolvedModel, engineModelId } = resolveAcpModel(ENGINE as any, model, {} as any)
    const turn = {
      input: { runId: `${subChatId}-run`, engine: ENGINE, cwd: agentDir, chatId: "chat", subChatId, prompt, mode: "agent", model },
      prepared: { secrets: {}, definition: getAcpEngineDefinition(ENGINE as any), resolvedModel, engineModelId },
      run: {
        runId: `${subChatId}-run`, subChatId, chatId: "chat", abortController, signal: abortController.signal,
        sink: { emit: (chunk: any) => { emitted.push(chunk); return true } }, userMessage: user, isAuthoritative: () => true,
        recordProviderSessionId: () => {},
      },
      scope: { hub: false, document: false, cwd: agentDir },
      provider: ENGINE, documentPrompt: null, hub: null, supersedesActiveRun: false,
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      transcript: () => ({ messages: [user], history: [], revision: 0, sessionId: null }),
      workspaceContext: async () => "", requireScope: () => {}, requireActive: () => {},
      saveAssistantMessage: async (message: any) => { saves.push(message); return { persisted: true, interrupted: false } },
    } as any
    return { outcome: acpAdapter.run(turn), emitted, saves }
  }

  it("answers instead of failing with \"Model m-pinned is not available\", and records the plain model id", async () => {
    const turn = runTurn("which-model")
    const outcome = await turn.outcome
    expect(outcome).toMatchObject({ status: "completed" })
    expect(turn.emitted.find((chunk) => chunk.type === "error")).toBeUndefined()
    const text = turn.saves.flatMap((message) => message.parts).filter((part: any) => part.type === "text").map((part: any) => part.text).join("")
    // The agent was never asked to switch: it runs the model it started on, and the message names it plainly.
    expect(text).toBe("model=m-pinned")
    expect(turn.saves[0].metadata.model).toBe("m-pinned")
  })

  it("a model the launch did not pin still goes through the library's switch (and its refusal is an error, as before)", async () => {
    const turn = runTurn("which-model", "m-other")
    const outcome = await turn.outcome
    expect(outcome).toMatchObject({ status: "failed" })
    expect(String((outcome as { errorText?: string }).errorText)).toContain('Model "m-other" is not available')
  })
})
