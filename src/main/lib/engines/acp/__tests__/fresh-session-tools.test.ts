/**
 * A session the agent could not resume is replaced by a fresh one (the stored session is gone: the agent
 * refuses `session/load`, or accepts it and fails the first prompt). The fresh session must be an ordinary
 * new session for the model: the same Gora tools with the same names, descriptions and full input schemas,
 * and a turn that starts, not fails. The scripted agent (fixtures/fake-acp-agent.mjs) starts the session's
 * MCP servers and reports the tool list it gets (scenario "list-tools"); the provider library, the MCP tool
 * proxy and the managed tools are the real ones.
 */
import Database from "better-sqlite3"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { z } from "zod"
import { tool } from "ai"
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../../db/migrate"

let sqlite: Database.Database
vi.mock("../../../db", async (orig) => ({ ...(await orig<object>()), getSqlite: () => sqlite }))

const agentDir = mkdtempSync(join(tmpdir(), "gora-fake-acp-fresh-"))
const agentEnv: Record<string, string> = {}
vi.mock("../../../custom-acp-agents", () => ({
  resolveCustomAcpAgent: (providerId: string) => ({
    providerId, label: "Fake agent", command: process.execPath,
    args: [resolve(import.meta.dirname, "fixtures/fake-acp-agent.mjs")],
    env: { FAKE_ACP_DIR: agentDir, ...agentEnv }, model: "",
  }),
}))
vi.mock("../../../agent-mcp/builtin-servers", async (orig) => ({ ...(await orig<object>()), getBuiltinMcpServersForAcp: () => [] }))
vi.mock("../../../claude/env", () => ({ getClaudeShellEnvironment: () => ({}) }))
vi.mock("../../../agent-skills/superpowers", () => ({ buildSuperpowersGuide: () => "GUIDE" }))
// A tool of the project tools with a required argument: the schema the model must be shown in full.
vi.mock("../../../project-orchestrator/tools", () => ({
  createProjectAcpTools: vi.fn(() => ({
    needs_args: tool({ description: "needs arguments", inputSchema: z.object({ name: z.string(), count: z.number().int().optional() }).strict(), execute: async () => "ok" }),
  })),
}))
vi.mock("../../../project-orchestrator/context", () => ({ buildProjectTurnContext: vi.fn(async () => "") }))
vi.mock("../../../project-orchestrator/task-reasoning", () => ({ taskChatReasoning: () => undefined }))
vi.mock("../../../life/mcp-server", () => ({ createLifeAcpTools: vi.fn(() => ({})), getAcpMcpToolTraceResolver: vi.fn(() => undefined) }))
const runSessions = new Map<string, string>()
vi.mock("../../../runs/registry", async (orig) => ({
  ...(await orig<object>()),
  getRunRegistry: () => ({ fail: () => undefined, providerSessions: () => runSessions }),
}))

import { acpAdapter } from "../adapter"
import { getAcpEngineDefinition } from "../definitions"
import { cleanupSubChatProvider, subChatProviderSessionId } from "../provider"

const ENGINE = "acp:fake"
let chat = 0
const chats: string[] = []

function subChat(options: { hub?: boolean } = {}) {
  const subChatId = `fresh-sub-${++chat}`
  chats.push(subChatId)
  const messages: any[] = []
  let runs = 0
  const start = (prompt: string, extra: { forceNewSession?: boolean } = {}) => {
    const runId = `${subChatId}-run-${++runs}`
    const user = { id: `${runId}-user`, role: "user", parts: [{ type: "text", text: prompt }], metadata: { provider: ENGINE } }
    messages.push(user)
    const abortController = new AbortController()
    const emitted: any[] = []
    const saves: any[] = []
    const logs = { warn: vi.fn(), info: vi.fn() }
    const turn = {
      input: { runId, engine: ENGINE, cwd: agentDir, chatId: "chat", subChatId, prompt, mode: "agent", ...extra },
      prepared: { secrets: {}, definition: getAcpEngineDefinition(ENGINE as any), resolvedModel: "", engineModelId: "" },
      run: {
        runId, subChatId, chatId: "chat", abortController, signal: abortController.signal,
        sink: { emit: (chunk: any) => { emitted.push(chunk); return true } }, userMessage: user, isAuthoritative: () => true,
        recordProviderSessionId: (sessionId: string) => { runSessions.set(user.id, sessionId) },
      },
      scope: { hub: options.hub === true, document: false, cwd: agentDir },
      provider: ENGINE, documentPrompt: null, supersedesActiveRun: false,
      hub: options.hub ? { systemPrompt: "HUB SYSTEM PROMPT", mode: null, digest: null, evoBlock: null, graphHints: null } : null,
      log: { ...logs, error: vi.fn(), debug: vi.fn() },
      transcript: () => ({ messages: [...messages], history: messages.slice(0, -1), revision: 0, sessionId: null }),
      workspaceContext: async () => "",
      requireScope: () => {}, requireActive: () => {},
      saveAssistantMessage: async (message: any) => { saves.push(message); messages.push(message); return { persisted: true, interrupted: false } },
    } as any
    const outcome = acpAdapter.run(turn)
    const text = () => saves.flatMap((message) => message.parts).filter((part: any) => part.type === "text").map((part: any) => part.text).join("")
    return { outcome, emitted, text, logs }
  }
  return { subChatId, messages, start }
}

type Tools = Record<string, { description?: string; inputSchema: any }>
/** What the agent's MCP client saw: the tools of the Gora proxy server and how the session was opened. */
function seen(text: string): { via: string; tools: Tools } {
  const match = /^via=(\w+) tools=(.*)$/s.exec(text)
  if (!match) throw new Error(`no tool list in the answer: ${text}`)
  const servers = JSON.parse(match[2]!) as Array<{ server: string; tools: Tools | null }>
  const proxy = servers.find((server) => server.server === "acp-ai-sdk-tools")
  if (!proxy?.tools) throw new Error(`the acp-ai-sdk-tools server listed no tools: ${match[2]!.slice(0, 300)}`)
  return { via: match[1]!, tools: proxy.tools }
}

beforeEach(() => {
  sqlite = new Database(":memory:")
  migrateDatabase(sqlite, REPO_MIGRATIONS_DIR)
  for (const key of Object.keys(agentEnv)) delete agentEnv[key]
  runSessions.clear()
})
afterEach(async () => {
  await Promise.all(chats.splice(0).map((subChatId) => cleanupSubChatProvider(subChatId)))
  sqlite.close()
})
afterAll(() => rmSync(agentDir, { recursive: true, force: true }))

describe("the tools a session shows the model", { timeout: 60_000 }, () => {
  async function baseline() {
    const a = subChat()
    const turn = a.start("list-tools")
    await turn.outcome
    return seen(turn.text())
  }

  it("a new session lists the Gora tools with their full input schemas (reference for the next tests)", async () => {
    const { via, tools } = await baseline()
    expect(via).toBe("new")
    expect(Object.keys(tools)).toEqual(expect.arrayContaining(["mac_command", "mac_status", "needs_args", "Task"]))
    expect(tools.mac_command!.inputSchema.required).toEqual(expect.arrayContaining(["grantId", "command"]))
    // The definition the model reads says an empty call is rejected.
    expect(tools.mac_command!.description).toMatch(/Required arguments: grantId, command; a call without them is rejected\.$/)
    expect(Object.keys(tools.mac_command!.inputSchema.properties)).toEqual(expect.arrayContaining(["grantId", "command"]))
    expect(tools.needs_args!.inputSchema).toMatchObject({ type: "object", required: ["name"] })
  })

  for (const mode of ["not-found", "prompt-not-found"]) {
    it(`a turn whose session cannot be resumed (${mode}) runs in a fresh session with exactly the same tools`, async () => {
      const reference = await baseline()
      const a = subChat()
      const first = a.start("hello")
      await first.outcome
      const stored = subChatProviderSessionId(a.subChatId)!
      expect(stored).toBeTruthy()
      // The agent is gone and has lost the session.
      await cleanupSubChatProvider(a.subChatId)
      agentEnv.FAKE_ACP_LOAD = mode
      const second = a.start("list-tools")
      expect(await second.outcome).toMatchObject({ status: "completed" })
      const fresh = seen(second.text())
      expect(subChatProviderSessionId(a.subChatId)).not.toBe(stored)
      expect(fresh.via).toBe("new")
      expect(fresh.tools).toEqual(reference.tools)
    })
  }

  it("a session that resumes lists the same tools too", async () => {
    const reference = await baseline()
    const a = subChat()
    await a.start("hello").outcome
    await cleanupSubChatProvider(a.subChatId)
    const second = a.start("list-tools")
    await second.outcome
    const resumed = seen(second.text())
    expect(resumed.via).toBe("load")
    expect(resumed.tools).toEqual(reference.tools)
  })
})

describe("the Home chat's fresh session", { timeout: 60_000 }, () => {
  it("gets the conversation it did not see (tool calls as prose), when the earlier session was lost", async () => {
    const home = subChat({ hub: true })
    const first = home.start("hello first")
    await first.outcome
    // The tool call of the earlier answer as the ACP engine stores it: the real tool inside the wrapper.
    home.messages[home.messages.length - 1]!.parts.push({
      type: "dynamic-tool", toolName: "acp.acp_provider_agent_dynamic_tool", toolCallId: "t1", state: "output-available",
      input: { toolCallId: "t1", toolName: "mcp__acp-ai-sdk-tools__mac_command", args: { grantId: "grt-1", command: { op: "terminal.spawn", args: { argv: ["/bin/zsh", "-lc", "make run"] } } } },
      output: "OUTPUT_NOT_COPIED",
    })
    await cleanupSubChatProvider(home.subChatId)
    agentEnv.FAKE_ACP_LOAD = "not-found"
    const second = home.start("echo again")
    expect(await second.outcome).toMatchObject({ status: "completed" })
    const prompt = second.text()
    expect(prompt).toContain("Owner: hello first")
    expect(prompt).toContain("your earlier session ended")
    expect(prompt).toContain("- used mac_command for terminal.spawn: /bin/zsh -lc make run")
    expect(prompt).not.toMatch(/OUTPUT_NOT_COPIED|grt-1/)
    expect(second.logs.warn.mock.calls.flat().join("\n")).toMatch(/could not load session .* fresh session starts/)
  })

  it("is not handed the conversation twice: a resumed session and a session started over on purpose get none", async () => {
    const home = subChat({ hub: true })
    await home.start("hello first").outcome
    const resumed = home.start("echo second")
    await resumed.outcome
    expect(resumed.text()).not.toContain("your earlier session ended")
    // A rotation or a client's fresh start carries its own context (system prompt).
    const over = home.start("echo third", { forceNewSession: true })
    await over.outcome
    expect(over.text()).not.toContain("your earlier session ended")
  })
})

