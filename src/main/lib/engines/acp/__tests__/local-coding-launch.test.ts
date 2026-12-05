/**
 * A local model connection's coding agent (`acp:local-<connection>`): Qwen
 * Code against the connection's base URL, the task's model passed per launch,
 * the API key in the environment only.
 */
import { describe, expect, it, vi } from "vitest"

vi.mock("../../../agent-mcp/builtin-servers", () => ({
  getBuiltinMcpServersForAcp: () => [{ name: "interix", command: process.execPath, args: [], env: [] }],
}))
vi.mock("../../../claude/env", () => ({ getClaudeShellEnvironment: () => ({}) }))
vi.mock("../../../claude-config", () => ({
  resolveProjectPathFromWorktree: (path: string) => path,
}))
vi.mock("../../../codex-cli", () => ({
  buildCodexProviderEnv: () => ({}),
  DEFAULT_CODEX_MODEL: "",
  extractCodexError: (error: unknown) => ({ message: String(error) }),
  extractCodexModelId: (model: unknown) => (typeof model === "string" ? model : undefined),
  getCodexAuthFingerprint: () => null,
  getCodexAuthMethodId: () => "chatgpt",
  getCodexMcpFingerprint: () => "fp",
  isCodexAuthError: () => false,
  pollCodexUsage: async () => null,
  resolveCodexMcpSnapshot: async () => ({ mcpServersForSession: [], groups: [], fingerprint: "fp", fetchedAt: 0, toolsResolved: false, entries: [] }),
}))
vi.mock("../../../codex-runtime", () => ({ codexAdapterLaunch: () => ({ command: process.execPath, args: ["codex-acp.js"], env: {} }) }))
vi.mock("../../../codex-session", () => ({ codexSessionId: () => undefined }))
vi.mock("../../../custom-acp-agents", () => ({
  resolveCustomAcpAgent: (id: string) => id.startsWith("acp:local-")
    ? {
        providerId: id, label: "qwen38 · Qwen Code", command: process.execPath,
        args: ["qwen.js", "--acp", "--auth-type", "openai", "--openai-base-url", "http://qwen38:8080/v1"],
        env: { OPENAI_BASE_URL: "http://qwen38:8080/v1", OPENAI_API_KEY: "secret-key" }, model: "qwen3.6-27b",
        local: { baseUrl: "http://qwen38:8080/v1" },
      }
    : { command: process.execPath, args: ["agent.js"], env: {}, model: "lfm2" },
}))
vi.mock("../../../log", () => ({ createLogger: () => ({ debug() {}, info() {}, warn() {}, error() {} }) }))
vi.mock("../../../i18n", () => ({ tm: (key: string) => key }))
vi.mock("../../../provider-availability", () => ({ assertProviderAvailable: async () => {} }))
vi.mock("../../../provider-connect/kimi", () => ({ kimiApiKeyEnv: () => ({}), resolveKimiBinaryPath: () => process.execPath }))
vi.mock("../../../provider-credentials", () => ({ getProviderCredentialService: () => ({ peekSecrets: () => ({}), getSecrets: async () => ({}) }) }))

import { assertAcpEngineAvailable, engineHooks, getAcpEngineDefinition, isAcpFamilyProvider, resolveAcpLaunch, resolveAcpModel } from "../definitions"

const secrets = {} as any

describe("local model coding agent launch", () => {
  it("is an ACP-family provider and passes the requested model as a launch argument", async () => {
    expect(isAcpFamilyProvider("acp:local-qwen38")).toBe(true)
    await expect(assertAcpEngineAvailable("acp:local-qwen38")).resolves.toBeUndefined()
    const launch = await resolveAcpLaunch({ engine: "acp:local-qwen38", cwd: "/tmp", model: "qwen3.6-27b", secrets, sessionName: "sub" })
    expect(launch.args).toEqual(["qwen.js", "--acp", "--auth-type", "openai", "--openai-base-url", "http://qwen38:8080/v1", "--model", "qwen3.6-27b"])
    expect(launch.env).toMatchObject({ OPENAI_BASE_URL: "http://qwen38:8080/v1", OPENAI_API_KEY: "secret-key", OPENAI_MODEL: "qwen3.6-27b" })
    expect(launch.args.join(" ")).not.toContain("secret-key")
    expect(launch.mcpServers).toEqual([expect.objectContaining({ name: "interix" })])
  })

  it("never reuses one model's process for another, and defaults to the connection's model", async () => {
    const a = await resolveAcpLaunch({ engine: "acp:local-qwen38", cwd: "/tmp", model: "qwen3.6-27b", secrets, sessionName: "sub" })
    const b = await resolveAcpLaunch({ engine: "acp:local-qwen38", cwd: "/tmp", model: "qwen3-8b", secrets, sessionName: "sub" })
    expect(a.fingerprint).not.toBe(b.fingerprint)
    const fallback = await resolveAcpLaunch({ engine: "acp:local-qwen38", cwd: "/tmp", model: "", secrets, sessionName: "sub" })
    expect(fallback.args.slice(-2)).toEqual(["--model", "qwen3.6-27b"])
    expect(resolveAcpModel("acp:local-qwen38", undefined, secrets)).toEqual({ resolvedModel: "qwen3.6-27b", engineModelId: "qwen3.6-27b" })
    const definition = getAcpEngineDefinition("acp:local-qwen38")
    expect(engineHooks.childModelId(definition, undefined)).toBe("qwen3.6-27b")
    expect(engineHooks.childModelId(definition, "qwen3-8b")).toBe("qwen3-8b")
  })

  it("leaves an ordinary custom ACP agent's launch unchanged", async () => {
    const launch = await resolveAcpLaunch({ engine: "acp:lfm", cwd: "/tmp", model: "lfm2", secrets, sessionName: "sub" })
    expect(launch.args).toEqual(["agent.js"])
  })
})
