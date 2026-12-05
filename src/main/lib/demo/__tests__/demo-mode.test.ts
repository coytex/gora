/**
 * Demo mode (GORA_DEMO=1) leaf guards: with the flag on nothing spawns a
 * provider CLI, reads the machine's CLI logins or calls the network, and the
 * schedulers never start; with the flag off the same calls take their normal
 * path. The engine pipeline and the orchestrator have their own suites
 * (runs/__tests__/demo-engine.test.ts, project-orchestrator/__tests__/runner-demo.integration.test.ts).
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const spawned = vi.hoisted(() => ({ calls: [] as string[] }))

vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: () => [], fromId: () => null },
  safeStorage: { isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => "" },
}))

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>()
  // Recorded and refused: no test here may start a real process.
  const record = (name: string) => (...args: unknown[]) => {
    spawned.calls.push(`${name}:${String(args[0])}`)
    throw new Error(`${name} blocked in this test`)
  }
  return { ...actual, spawn: record("spawn"), execFile: record("execFile"), execSync: record("execSync"), execFileSync: record("execFileSync") }
})

const credentials = vi.hoisted(() => ({ revision: 7, getSecrets: async () => ({}) }))
vi.mock("../../provider-credentials", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../provider-credentials")>()),
  getProviderCredentialService: () => credentials,
}))

import { installRuntime } from "../../../runtime"
import { createTestRuntime } from "../../../runtime/testing"
import {
  DEMO_ASSISTANT_REPLY,
  DEMO_DISK_FREE_BYTES,
  DEMO_DISK_TOTAL_BYTES,
  DEMO_REPLIES_FILE,
  demoDiskUsage,
  demoReplyFor,
  demoStreamPieces,
  isDemoMode,
} from ".."

// The guarded modules are imported lazily; give a loaded parallel run room.
vi.setConfig({ testTimeout: 30_000 })

let profileRoot: string
const fetchSpy = vi.fn(async () => { throw new Error("network in a test") })

beforeAll(() => {
  profileRoot = mkdtempSync(join(tmpdir(), "gora-demo-mode-"))
  installRuntime(createTestRuntime({ profileRoot }))
})
afterAll(() => rmSync(profileRoot, { recursive: true, force: true }))

beforeEach(() => {
  spawned.calls = []
  fetchSpy.mockClear()
  vi.stubGlobal("fetch", fetchSpy)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  rmSync(join(profileRoot, DEMO_REPLIES_FILE), { force: true })
})

const demoOn = () => vi.stubEnv("GORA_DEMO", "1")

describe("demo mode flag", () => {
  it("is read at call time and only for GORA_DEMO=1", () => {
    vi.stubEnv("GORA_DEMO", "")
    expect(isDemoMode()).toBe(false)
    vi.stubEnv("GORA_DEMO", "true")
    expect(isDemoMode()).toBe(false)
    demoOn()
    expect(isDemoMode()).toBe(true)
  })
})

describe("canned replies", () => {
  it("falls back to the built-in English reply", () => {
    expect(demoReplyFor({ chatId: "c", subChatId: "s", prompt: "hi" })).toBe(DEMO_ASSISTANT_REPLY)
    expect(DEMO_ASSISTANT_REPLY).toBe("This is a demo of Gora — replies here are pre-recorded.")
  })

  it("follows a script in userData by sub-chat, chat or prompt", () => {
    writeFileSync(join(profileRoot, DEMO_REPLIES_FILE), JSON.stringify({
      default: "Scripted default.",
      replies: [
        { subChatId: "s-1", reply: "For s-1." },
        { chatId: "c-2", match: "plan", reply: "A plan for c-2." },
        { match: "weather", reply: "Sunny." },
        { reply: "a rule without a key never matches" },
      ],
    }))
    expect(demoReplyFor({ chatId: "c-1", subChatId: "s-1", prompt: "anything" })).toBe("For s-1.")
    expect(demoReplyFor({ chatId: "c-2", subChatId: "s-9", prompt: "Make a PLAN" })).toBe("A plan for c-2.")
    expect(demoReplyFor({ chatId: "c-2", subChatId: "s-9", prompt: "no match" })).toBe("Scripted default.")
    expect(demoReplyFor({ chatId: "c-3", prompt: "How is the Weather?" })).toBe("Sunny.")
  })

  it("streams the whole text in a few-word pieces", () => {
    const pieces = demoStreamPieces(DEMO_ASSISTANT_REPLY)
    expect(pieces.length).toBeGreaterThan(1)
    expect(pieces.join("")).toBe(DEMO_ASSISTANT_REPLY)
  })
})

describe("fake machine data", () => {
  it("reports a fixed 1 TB drive with 742 GB free and plausible root sizes", () => {
    const usage = demoDiskUsage([{ id: "library", label: "L" }, { id: "workspaces", label: "W" }, { id: "other", label: "O" }])
    expect(usage.total).toBe(DEMO_DISK_TOTAL_BYTES)
    expect(usage.free).toBe(DEMO_DISK_FREE_BYTES)
    expect(usage.total).toBe(1_000_000_000_000)
    expect(usage.free).toBe(742_000_000_000)
    expect(usage.used).toBe(usage.total - usage.free)
    for (const root of usage.roots) {
      expect(root.files).toBeGreaterThan(0)
      expect(root.bytes).toBeGreaterThan(0)
    }
    expect(usage.roots.reduce((sum, root) => sum + root.bytes, 0)).toBeLessThan(usage.used)
    expect(usage.roots[0]).toMatchObject({ id: "library", label: "L" })
  })
})

describe("provider sign-in states", () => {
  it("demo: Claude, Codex and Kimi read as signed in without probing the machine", async () => {
    demoOn()
    const { getProviderAvailability, detectKimiCli } = await import("../../provider-availability")
    const snapshot = await getProviderAvailability()
    expect(snapshot.revision).toBe(7)
    expect(snapshot.providers["claude-code"].available).toBe(true)
    expect(snapshot.providers.codex.available).toBe(true)
    expect(snapshot.providers.kimi.available).toBe(true)
    expect(snapshot.providers.cursor.available).toBe(false)
    expect(detectKimiCli()).toEqual({ installed: true, loggedIn: true })
    expect(spawned.calls).toEqual([])
  })

  it("demo: the codex CLI is never spawned", async () => {
    demoOn()
    const codex = await import("../../codex-cli")
    codex.invalidateCodexIntegrationCache()
    const status = await codex.getCodexIntegrationSnapshot()
    expect(status).toMatchObject({ state: "connected_chatgpt", isConnected: true, exitCode: 0 })
    expect(await codex.runCodexCli(["mcp", "list", "--json"])).toMatchObject({ stdout: "[]", exitCode: 0 })
    await expect(codex.runCodexCliChecked(["mcp", "add", "x", "--", "x"])).rejects.toThrow(/demo/)
    expect(await codex.getAllCodexMcpConfigHandler()).toEqual({ groups: [] })
    expect((await codex.getCodexModelCatalog()).models.length).toBeGreaterThan(0)
    codex.invalidateCodexIntegrationCache()
    expect(spawned.calls).toEqual([])
  })

  it("flag off: codex status runs the CLI (the spawn recorder sees it)", async () => {
    vi.stubEnv("GORA_DEMO", "")
    const codex = await import("../../codex-cli")
    await codex.runCodexCli(["login", "status"], { timeoutMs: 5_000 }).catch(() => null)
    expect(spawned.calls.some((call) => call.startsWith("spawn:"))).toBe(true)
  })

  it("demo: no cursor-agent or ACP agent probe, no Claude keychain read", async () => {
    demoOn()
    const { probeCursorRuntime } = await import("../../provider-runtime")
    expect(await probeCursorRuntime("key", { bypassCache: true })).toMatchObject({ installed: false, authenticated: false, models: [] })
    const { probeAcpAgent, authenticateAcpAgent } = await import("../../provider-connect/acp-probe")
    const launch = { command: "/bin/false", args: [], env: {} } as any
    expect((await probeAcpAgent(launch)).ok).toBe(false)
    expect(await authenticateAcpAgent(launch, "m")).toMatchObject({ ok: false })
    const token = await import("../../claude-token")
    expect(token.getExistingClaudeCredentials()).toBeNull()
    await expect(token.refreshClaudeToken("r")).rejects.toThrow(/demo/)
    expect(spawned.calls).toEqual([])
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe("provider SDKs and HTTP providers", () => {
  it("demo: the Claude SDK, ACP agents and OpenAI-compatible endpoints refuse to start", async () => {
    demoOn()
    const { getClaudeQuery } = await import("../../claude/launch")
    await expect(getClaudeQuery()).rejects.toThrow(/demo/)
    const { createAcpProvider } = await import("../../engines/acp/provider")
    expect(() => createAcpProvider({ command: "x", args: [], env: {}, mcpServers: [] } as any, "/tmp", { persistSession: false })).toThrow(/demo/)
    const { compatibleLanguageModel } = await import("../../openai-compatible/runtime")
    expect(() => compatibleLanguageModel({ id: "openai:x", baseUrl: "http://127.0.0.1:1/v1" }, "m", fetchSpy as any)).toThrow(/demo/)
    const { discoverOpenAICompatibleModels } = await import("../../openai-compatible/config")
    expect(await discoverOpenAICompatibleModels({ id: "openai:x", name: "x", baseUrl: "http://127.0.0.1:1/v1", models: ["m1"], enabled: true } as any, fetchSpy as any))
      .toEqual({ models: [{ id: "m1", name: "m1" }], source: "saved" })
    const { checkOllamaStatus } = await import("../../ollama/detector")
    expect(await checkOllamaStatus()).toEqual({ available: false, models: [] })
    const { resolveVoiceKeys } = await import("../../voice/service")
    expect(await resolveVoiceKeys({ OPENAI_API_KEY: "sk-real", ELEVENLABS_API_KEY: "x" } as any)).toEqual({})
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(spawned.calls).toEqual([])
  })

  it("flag off: the same calls take their normal path", async () => {
    vi.stubEnv("GORA_DEMO", "")
    const { discoverOpenAICompatibleModels } = await import("../../openai-compatible/config")
    const request = vi.fn(async () => new Response(JSON.stringify({ data: [{ id: "remote-model" }] }), { status: 200 }))
    expect(await discoverOpenAICompatibleModels({ id: "openai:x", name: "x", baseUrl: "http://127.0.0.1:1/v1", models: [], enabled: true } as any, request as any))
      .toEqual({ models: [{ id: "remote-model", name: "remote-model" }], source: "remote" })
    expect(request).toHaveBeenCalledTimes(1)
    const { resolveVoiceKeys } = await import("../../voice/service")
    expect((await resolveVoiceKeys({ OPENAI_API_KEY: "sk-env" } as any)).openai).toBe("sk-env")
    const { checkOllamaStatus } = await import("../../ollama/detector")
    expect((await checkOllamaStatus()).available).toBe(false)
    expect(fetchSpy).toHaveBeenCalled()
  })
})

describe("one-shot LLM", () => {
  it("demo: always unavailable, so nothing canned is stored as an AI tip", async () => {
    demoOn()
    const hub = await import("../../life/hub-llm")
    const provider = vi.fn(async () => "from the provider")
    hub.setOneShotLlmForTests(provider)
    try {
      await expect(hub.oneShotLlm({ system: "s", user: "u" })).rejects.toBeInstanceOf(hub.LlmUnavailableError)
      await expect(hub.oneShotLlm({ system: "s", user: "u", validate: () => { throw new Error("not JSON") } }))
        .rejects.toBeInstanceOf(hub.LlmUnavailableError)
      expect(provider).not.toHaveBeenCalled()
    } finally {
      hub.setOneShotLlmForTests(null)
    }
    expect(spawned.calls).toEqual([])
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("flag off: the provider answers", async () => {
    vi.stubEnv("GORA_DEMO", "")
    const hub = await import("../../life/hub-llm")
    hub.setOneShotLlmForTests(async () => "from the provider")
    try {
      expect(await hub.oneShotLlm({ system: "s", user: "u" })).toBe("from the provider")
    } finally {
      hub.setOneShotLlmForTests(null)
    }
  })
})

describe("renderer requests to provider APIs", () => {
  it("matches provider API hosts, their subdomains and chatgpt.com/backend-api", async () => {
    const { isDemoBlockedProviderUrl } = await import("../network-block")
    for (const url of [
      "https://openrouter.ai/api/v1/models",
      "https://OpenRouter.ai./api/v1/models",
      "https://api.openai.com/v1/chat/completions",
      "https://auth.openai.com/codex/device",
      "https://api.anthropic.com/v1/messages",
      "https://api.moonshot.ai/v1/models",
      "https://api.moonshot.cn/v1/models",
      "https://api.kimi.com/coding/v1",
      "https://generativelanguage.googleapis.com/v1beta/models",
      "https://chatgpt.com/backend-api",
      "https://chatgpt.com/backend-api/codex/responses",
      "https://api.groq.com/openai/v1/audio/transcriptions",
      "https://api.elevenlabs.io/v1/speech-to-text",
      "https://api.deepgram.com/v1/listen",
      "https://tts.api.cloud.yandex.net/speech/v1/tts:synthesize",
      "wss://api.openai.com/v1/realtime",
      "http://eu.openrouter.ai/x",
    ]) expect(isDemoBlockedProviderUrl(url), url).toBe(true)
  })

  it("leaves everything else alone", async () => {
    const { isDemoBlockedProviderUrl } = await import("../network-block")
    for (const url of [
      "http://localhost:5173/",
      "http://127.0.0.1:11434/v1/models",
      "gora-asset://abc",
      "file:///Applications/Gora.app/index.html",
      "devtools://devtools/bundled/inspector.html",
      "https://chatgpt.com/",
      "https://chatgpt.com/backend-apix",
      "https://notopenrouter.ai/api",
      "https://openrouter.ai.example.com/api",
      "https://openai.com/",
      "https://github.com/openrouter.ai",
      "https://example.com/?u=https://api.openai.com/v1",
      "not a url",
    ]) expect(isDemoBlockedProviderUrl(url), url).toBe(false)
  })

  it("cancels only provider requests on every session given", async () => {
    const { installDemoNetworkBlock } = await import("../network-block")
    const listeners: Array<(details: { url: string }, callback: (response: { cancel?: boolean }) => void) => void> = []
    const fakeSession = () => ({ webRequest: { onBeforeRequest: vi.fn((listener: (typeof listeners)[number]) => { listeners.push(listener) }) } })
    const shared = fakeSession()
    const lines: string[] = []
    installDemoNetworkBlock([shared, fakeSession(), shared], (line) => lines.push(line))
    expect(listeners).toHaveLength(2)
    const answer = (url: string) => {
      const responses: Array<{ cancel?: boolean }> = []
      for (const listener of listeners) listener({ url }, (response) => responses.push(response))
      return responses
    }
    expect(answer("https://openrouter.ai/api/v1/models")).toEqual([{ cancel: true }, { cancel: true }])
    expect(answer("http://localhost:5173/")).toEqual([{ cancel: false }, { cancel: false }])
    expect(lines).toEqual(["[Demo] blocked a provider request: https://openrouter.ai", "[Demo] blocked a provider request: https://openrouter.ai"])
  })
})

describe("startup and schedulers", () => {
  it("demo: startup run recovery leaves the database alone", async () => {
    demoOn()
    const { recoverInterruptedRunsOnStartup } = await import("../../runs/recovery")
    const sqlite = vi.fn(() => { throw new Error("must not open the database") })
    expect(recoverInterruptedRunsOnStartup({ sqlite: sqlite as any, log: () => {} })).toBeNull()
    expect(sqlite).not.toHaveBeenCalled()
  })

  it("flag off: startup run recovery opens the database", async () => {
    vi.stubEnv("GORA_DEMO", "")
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { recoverInterruptedRunsOnStartup } = await import("../../runs/recovery")
    const sqlite = vi.fn(() => { throw new Error("no database in this test") })
    expect(recoverInterruptedRunsOnStartup({ sqlite: sqlite as any, log: () => {} })).toBeNull()
    expect(sqlite).toHaveBeenCalledTimes(1)
  })

  it("demo: day analytics, reminder agents, MCP warm-up and the skills folder never start", async () => {
    // Heavy imports first, outside the timer spies.
    const analytics = await import("../../life/day-analytics")
    const reminders = await import("../../reminders/agent-runs")
    const domain = await import("../../../bootstrap/domain-runtime")
    const mcp = await import("../../trpc/routers/claude")
    demoOn()
    const intervals = vi.spyOn(globalThis, "setInterval")
    const timeouts = vi.spyOn(globalThis, "setTimeout")
    analytics.startDayAnalyticsRunner()
    expect(await analytics.nightlyTick()).toBeNull()
    reminders.startReminderAgentRunner()
    const startTurn = vi.fn()
    expect(await reminders.runDueReminderAgents({ startTurn: startTurn as any, database: (() => { throw new Error("no db") }) as any })).toBe(0)
    expect(startTurn).not.toHaveBeenCalled()
    expect(intervals).not.toHaveBeenCalled()
    expect(timeouts).not.toHaveBeenCalled()
    expect(await mcp.getAllMcpConfigHandler()).toEqual({ groups: [] })
    await domain.warmUpMcpCaches()
    await domain.ensureSharedSkills()
    expect(spawned.calls).toEqual([])
    expect(fetchSpy).not.toHaveBeenCalled()
  }, 30_000)
})
