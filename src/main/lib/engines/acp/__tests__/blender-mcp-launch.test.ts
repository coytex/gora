/**
 * The Blender MCP in ACP launches (Codex, Kimi, the other ACP agents): offered
 * by default with the session's folder as its project, scoped or switched off by
 * Gora's MCP policy, and part of the provider's reuse identity so a provider is
 * never reused across projects. Fakes as in launch-mcp-policy.test.ts.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { McpCredentialFile, McpPolicyFile } from "../../../mcp-policy/policy"

const state = vi.hoisted(() => ({
  /** `codex mcp list` per project ("" = user level). */
  bin: "",
  nativeByProject: {} as Record<string, Array<{ name: string; url: string }>>,
  policies: { version: 1, servers: {} } as McpPolicyFile,
  credentials: { version: 1, servers: {} } as McpCredentialFile,
}))

vi.mock("../../../agent-mcp/builtin-servers", () => ({
  getBuiltinMcpServersForAcp: (_session: string, options?: { cwd?: string }) => [
    { name: "interix", command: process.execPath, args: [], env: [] },
    { name: "blender", command: process.execPath, args: ["blender-mcp.cjs"], env: [{ name: "GORA_BLENDER_PROJECT_DIR", value: options?.cwd ?? "" }] },
  ],
}))
vi.mock("../../../claude/env", () => ({ getClaudeShellEnvironment: () => ({ PATH: state.bin }) }))
vi.mock("../../../claude-config", () => ({ resolveProjectPathFromWorktree: (path: string) => path }))
vi.mock("../../../codex-cli", () => ({
  buildCodexProviderEnv: () => ({ CODEX_CONFIG: JSON.stringify({ model_reasoning_effort: "high" }) }),
  DEFAULT_CODEX_MODEL: "",
  extractCodexError: (error: unknown) => ({ message: String(error) }),
  extractCodexModelId: (model: unknown) => (typeof model === "string" ? model : undefined),
  getCodexAuthFingerprint: () => null,
  getCodexAuthMethodId: () => "chatgpt",
  getCodexMcpFingerprint: () => "fp",
  isCodexAuthError: () => false,
  pollCodexUsage: async () => null,
  resolveCodexMcpSnapshot: async (params: { lookupPath?: string | null }) => {
    const servers = state.nativeByProject[params.lookupPath ?? ""] ?? []
    return {
      mcpServersForSession: servers.map((server) => ({ name: server.name, type: "http", url: server.url, headers: [] })),
      groups: [],
      fingerprint: "fp",
      fetchedAt: 0,
      toolsResolved: false,
      entries: servers.map((server) => ({ name: server.name, enabled: true, transport: { type: "streamable_http", url: server.url } })),
    }
  },
}))
vi.mock("../../../codex-runtime", () => ({ codexAdapterLaunch: () => ({ command: process.execPath, args: ["codex-acp.js"], env: {} }) }))
vi.mock("../../../codex-session", () => ({ codexSessionId: () => undefined }))
vi.mock("../../../custom-acp-agents", () => ({
  resolveCustomAcpAgent: () => ({ command: process.execPath, args: ["agent.js"], env: {}, model: "" }),
}))
vi.mock("../../../log", () => ({ createLogger: () => ({ debug() {}, info() {}, warn() {}, error() {} }) }))
vi.mock("../../../i18n", () => ({ tm: (key: string) => key }))
vi.mock("../../../provider-availability", () => ({ assertProviderAvailable: async () => {} }))
vi.mock("../../../provider-connect/kimi", () => ({ kimiApiKeyEnv: () => ({}), resolveKimiBinaryPath: () => process.execPath }))
vi.mock("../../../provider-credentials", () => ({ getProviderCredentialService: () => ({ peekSecrets: () => ({}) }) }))
vi.mock("../../../mcp-policy/store", () => ({
  loadMcpPolicyState: async () => ({ policies: structuredClone(state.policies), credentials: structuredClone(state.credentials) }),
  getMcpCredentialStore: () => ({ set: async () => {} }),
}))

import { resolveAcpLaunch, type AnyAcpEngine } from "../definitions"

const root = mkdtempSync(join(tmpdir(), "gora-acp-blender-"))
const alpha = join(root, "alpha")
const beta = join(root, "beta")
afterAll(() => rmSync(root, { recursive: true, force: true }))

beforeEach(() => {
  state.bin = join(root, "bin")
  mkdirSync(state.bin, { recursive: true })
  for (const name of ["opencode", "qwen"]) writeFileSync(join(state.bin, name), "", { mode: 0o755 })
  for (const dir of [alpha, beta]) mkdirSync(dir, { recursive: true })
  state.policies = { version: 1, servers: {} }
  state.credentials = { version: 1, servers: {} }
  state.nativeByProject = {}
})

const launch = (engine: AnyAcpEngine, cwd: string) =>
  resolveAcpLaunch({ engine, cwd, projectPath: cwd, model: "", secrets: {} as never, sessionName: "sc-1" })
const names = (servers: Array<Record<string, unknown>>) => servers.map((server) => server.name).sort()
const key = "claude::__global__::blender"

describe.each(["codex", "kimi", "opencode", "qwen", "acp:custom-agent"] as AnyAcpEngine[])("%s", (engine) => {
  it("gets Blender by default, with the session's folder as its project", async () => {
    const result = await launch(engine, alpha)
    expect(names(result.mcpServers)).toEqual(["blender", "interix"])
    const blender = result.mcpServers.find((server) => server.name === "blender") as { env: Array<{ name: string; value: string }> }
    expect(blender.env).toContainEqual({ name: "GORA_BLENDER_PROJECT_DIR", value: alpha })
  })

  it("loses Blender where the policy keeps it out (selected projects, this one not ticked)", async () => {
    state.policies.servers[key] = { scope: "projects", projects: [alpha], auth: "shared" }
    expect(names((await launch(engine, alpha)).mcpServers)).toEqual(["blender", "interix"])
    expect(names((await launch(engine, beta)).mcpServers)).toEqual(["interix"])
  })

  it("never reuses a provider across projects: the fingerprint carries the project, and only when Blender is in", async () => {
    const inAlpha = await launch(engine, alpha)
    const inBeta = await launch(engine, beta)
    expect(inAlpha.fingerprint).not.toBe(inBeta.fingerprint)
    expect(inAlpha.fingerprint).toContain(`blender:${alpha}`)
    state.policies.servers[key] = { scope: "projects", projects: [], auth: "shared" }
    expect(await launch(engine, alpha)).toMatchObject({ fingerprint: expect.not.stringContaining("blender") })
  })
})
