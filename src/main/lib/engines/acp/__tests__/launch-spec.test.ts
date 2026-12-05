/**
 * The registry agents' launch: where the binary comes from, what the environment carries, which model id the agent gets,
 * what makes a cached agent stale, and when an agent counts as available. OpenCode and Qwen Code take OpenRouter when Gora
 * holds a key and their own providers otherwise.
 */
import Database from "better-sqlite3"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { migrateDatabase, REPO_MIGRATIONS_DIR } from "../../../db/migrate"

let sqlite: Database.Database
vi.mock("../../../db", async (orig) => ({ ...(await orig<object>()), getSqlite: () => sqlite }))

const state = vi.hoisted(() => ({ bin: "", openRouter: false }))
vi.mock("../../../agent-mcp/builtin-servers", () => ({ getBuiltinMcpServersForAcp: () => [{ name: "interix", command: process.execPath, args: [], env: [] }] }))
vi.mock("../../../claude/env", () => ({ getClaudeShellEnvironment: () => ({ PATH: state.bin }) }))
vi.mock("../../../claude-config", () => ({ resolveProjectPathFromWorktree: (path: string) => path }))
vi.mock("../../../custom-acp-agents", () => ({ resolveCustomAcpAgent: () => { throw new Error("not a stored agent") } }))
vi.mock("../../../log", () => ({ createLogger: () => ({ debug() {}, info() {}, warn() {}, error() {} }) }))
vi.mock("../../../i18n", () => ({ tm: (key: string) => key }))
vi.mock("../../../provider-availability", () => ({ assertProviderAvailable: async () => {} }))
vi.mock("../../../provider-connect/kimi", () => ({ kimiApiKeyEnv: () => ({}), resolveKimiBinaryPath: () => null }))
vi.mock("../../../provider-credentials", () => ({
  getProviderCredentialService: () => ({
    peekSecrets: () => (state.openRouter ? { customModel: { token: "sk-or-1234", baseUrl: "https://openrouter.ai/api/v1", model: "x/y" } } : {}),
    getSecrets: async () => ({}),
    notifyExternalChange: () => {},
  }),
}))
// The runtime's secret store, as a pass-through: the real encrypted-env code runs against the in-memory profile.
vi.mock("../../../../runtime", () => ({
  getRuntime: () => ({ secrets: { isProtected: () => true, encryptString: (text: string) => Buffer.from(text), decryptString: (buffer: Buffer) => buffer.toString() }, host: { paths: { profileRoot: "/tmp/none" } } }),
}))

import { assertAcpEngineAvailable, buildAcpProviderEnv, getAcpEngineDefinition, resolveAcpLaunch, resolveAcpModel } from "../definitions"
import { recordAuthRequired, recordInitialize } from "../../../acp-agents/capabilities"
import { specAvailability } from "../../../acp-agents/availability"
import { getAcpAgentSpec } from "../../../acp-agents/specs"
import { readStoredEnv, writeStoredEnv } from "../../../acp-agents/auth"

const root = mkdtempSync(join(tmpdir(), "gora-acp-spec-launch-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const install = (...names: string[]) => { for (const name of names) { writeFileSync(join(state.bin, name), "", { mode: 0o755 }); chmodSync(join(state.bin, name), 0o755) } }
const setStored = (id: string, values: Record<string, string>) => writeStoredEnv(getAcpAgentSpec(id)!, values)
const launch = (engine: string, model = "", secrets: object = {}) => resolveAcpLaunch({ engine: engine as never, cwd: "/tmp", model, secrets: secrets as never, sessionName: "s-1" })

const KEYS = ["OPENAI_API_KEY", "OPENAI_BASE_URL", "OPENAI_MODEL", "XAI_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY"]
const saved: Record<string, string | undefined> = {}

beforeEach(() => {
  sqlite = new Database(":memory:")
  migrateDatabase(sqlite, REPO_MIGRATIONS_DIR)
  state.bin = mkdtempSync(join(root, "bin-"))
  mkdirSync(state.bin, { recursive: true })
  state.openRouter = false
  // The machine running the tests may have such keys of its own.
  for (const key of KEYS) { saved[key] = process.env[key]; delete process.env[key] }
})
afterEach(() => {
  sqlite.close()
  for (const key of KEYS) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key] }
})

describe("OpenCode and Qwen Code: their own providers, OpenRouter as an option", () => {
  it("without an OpenRouter key OpenCode runs on its own: no OpenRouter env, the model id is its own", async () => {
    install("opencode")
    const result = await launch("opencode", "opencode/big-pickle")
    expect(result.command).toBe(join(state.bin, "opencode"))
    expect(result.args).toEqual(["acp"])
    expect(result.env.OPENROUTER_API_KEY).toBeUndefined()
    expect(resolveAcpModel("opencode", "opencode/big-pickle", {})).toEqual({ resolvedModel: "opencode/big-pickle", engineModelId: "opencode/big-pickle" })
    expect(resolveAcpModel("opencode", "auto", {})).toEqual({ resolvedModel: "", engineModelId: "" })
    expect(getAcpEngineDefinition("opencode").toModelId("anthropic/claude")).toBe("anthropic/claude")
  })

  it("with an OpenRouter key it is the old route: the key in the environment, the openrouter/ prefix", async () => {
    state.openRouter = true
    install("opencode")
    const secrets = { openRouterApiKey: "sk-or-1234", openRouterModel: "x/y" }
    const result = await launch("opencode", "x/y", secrets)
    expect(result.env.OPENROUTER_API_KEY).toBe("sk-or-1234")
    expect(resolveAcpModel("opencode", "x/y", secrets)).toEqual({ resolvedModel: "x/y", engineModelId: "openrouter/x/y" })
    expect(getAcpEngineDefinition("opencode").childModelId!("x/y")).toBe("openrouter/x/y")
  })

  it("Qwen Code native: the owner's stored key and endpoint reach it, and it asks for the OpenAI method", async () => {
    install("qwen")
    setStored("qwen", { OPENAI_API_KEY: "sk-own", OPENAI_BASE_URL: "http://localhost:8080/v1" })
    const result = await launch("qwen", "qwen3-coder")
    expect(result.env).toMatchObject({ OPENAI_API_KEY: "sk-own", OPENAI_BASE_URL: "http://localhost:8080/v1", OPENAI_MODEL: "qwen3-coder" })
    expect(result.authMethodId).toBe("openai")
    expect(result.args).toEqual(["--acp"])
    // No key stored and none from OpenRouter: it is not told to authenticate by key.
    setStored("qwen", { OPENAI_API_KEY: "", OPENAI_BASE_URL: "" })
    expect((await launch("qwen")).authMethodId).toBeUndefined()
  })

  it("Qwen Code through OpenRouter keeps pointing at it, and the OpenRouter route wins over a stored key", async () => {
    state.openRouter = true
    install("qwen")
    setStored("qwen", { OPENAI_API_KEY: "sk-own" })
    const result = await launch("qwen", "x/y", { openRouterApiKey: "sk-or-1234" })
    expect(result.env).toMatchObject({ OPENAI_API_KEY: "sk-or-1234", OPENAI_BASE_URL: "https://openrouter.ai/api/v1", OPENAI_MODEL: "x/y" })
  })
})

describe("a registry agent (acp:grok, acp:antigravity)", () => {
  it("launches the pinned command from its spec, with the stored key in the environment and never in argv", async () => {
    install("grok", "agy")
    setStored("grok", { XAI_API_KEY: "xai-secret" })
    const grok = await launch("acp:grok")
    expect(grok.command).toBe(join(state.bin, "grok"))
    expect(grok.args).toEqual(["--no-auto-update", "agent", "stdio"])
    expect(grok.env.XAI_API_KEY).toBe("xai-secret")
    expect(grok.args.join(" ")).not.toContain("xai-secret")
    expect(grok.mcpServers).toEqual([expect.objectContaining({ name: "interix" })])
    const agy = await launch("acp:antigravity")
    expect(agy.command).toBe(join(state.bin, "agy"))
    expect(agy.args).toEqual(["acp"])
  })

  it("an unnamed model keeps the agent's own; a named one is passed through untouched", () => {
    expect(resolveAcpModel("acp:grok", undefined, {})).toEqual({ resolvedModel: "", engineModelId: "" })
    expect(resolveAcpModel("acp:grok", "default", {})).toEqual({ resolvedModel: "", engineModelId: "" })
    expect(resolveAcpModel("acp:grok", "grok-4.5", {})).toEqual({ resolvedModel: "grok-4.5", engineModelId: "grok-4.5" })
  })

  it("a changed key or binary makes the cached agent stale; the same launch does not", async () => {
    install("grok")
    setStored("grok", { XAI_API_KEY: "one" })
    const a = await launch("acp:grok")
    expect((await launch("acp:grok")).fingerprint).toBe(a.fingerprint)
    setStored("grok", { XAI_API_KEY: "two" })
    const b = await launch("acp:grok")
    expect(b.fingerprint).not.toBe(a.fingerprint)
    // The key itself is never part of the fingerprint text.
    expect(b.fingerprint).not.toContain("two")
    expect(readStoredEnv("grok")).toEqual({ XAI_API_KEY: "two" })
  })

  it("says where to install it when the binary is missing", async () => {
    await expect(launch("acp:grok")).rejects.toThrow(/Grok Build is not installed/)
  })

  it("is available when installed and not known to be signed out; not when missing or asked to sign in", async () => {
    const grok = getAcpAgentSpec("grok")!
    await expect(assertAcpEngineAvailable("acp:grok")).rejects.toThrow(/not installed/)
    install("grok")
    await expect(assertAcpEngineAvailable("acp:grok")).resolves.toBeUndefined()
    // Never checked: usable, but flagged as unverified.
    expect(specAvailability(grok)).toMatchObject({ available: true, unverified: true, auth: "unknown" })
    recordInitialize("acp:grok", { agentCapabilities: {} }, "fp")
    recordAuthRequired("acp:grok")
    expect(specAvailability(grok)).toMatchObject({ available: false, reason: "not-configured", auth: "signed-out" })
    await expect(assertAcpEngineAvailable("acp:grok")).rejects.toThrow(/not signed in/)
    // A stored key counts as signed in.
    setStored("grok", { XAI_API_KEY: "k" })
    expect(specAvailability(grok)).toMatchObject({ available: true, auth: "signed-in" })
  })

  it("OpenCode is usable without any sign-in once installed (its free models need none)", () => {
    const opencode = getAcpAgentSpec("opencode")!
    expect(specAvailability(opencode)).toMatchObject({ available: false, reason: "runtime-missing" })
    install("opencode")
    expect(specAvailability(opencode)).toMatchObject({ available: true, unverified: false })
  })

  it("an auth error of the agent is recognised from its own wording", () => {
    const isAuth = getAcpEngineDefinition("acp:grok").isAuthError!
    expect(isAuth({ message: "Authentication required" })).toBe(true)
    expect(isAuth({ message: "please run grok login first" })).toBe(true)
    expect(isAuth({ message: "rate limited" })).toBe(false)
  })

  it("builds an environment from the stored values without leaking them into other engines", () => {
    setStored("grok", { XAI_API_KEY: "xai-secret" })
    expect(buildAcpProviderEnv(getAcpEngineDefinition("acp:grok"), "", "").XAI_API_KEY).toBe("xai-secret")
    expect(buildAcpProviderEnv(getAcpEngineDefinition("acp:antigravity"), "", "").XAI_API_KEY).toBeUndefined()
  })
})
