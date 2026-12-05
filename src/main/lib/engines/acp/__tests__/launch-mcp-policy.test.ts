/**
 * ACP launches under Gora's MCP policy. Codex loads its own config.toml, so
 * a server the policy keeps out of a project is disabled for that session via
 * CODEX_CONFIG (`mcp_servers.<name>.enabled = false`) and a project's own key
 * goes in as a header override; config.toml is not touched. Kimi and the other
 * ACP agents get Gora's built-ins only, whatever the policy says.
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
  getBuiltinMcpServersForAcp: () => [{ name: "interix", command: process.execPath, args: [], env: [] }],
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

import { MCP_GLOBAL_ORIGIN, mcpPolicyKey } from "../../../../../shared/mcp-policy"
import { resolveAcpLaunch, type AnyAcpEngine } from "../definitions"

const root = mkdtempSync(join(tmpdir(), "gora-acp-mcp-policy-"))
const rt = join(root, "orders")
const helpdesk = join(root, "Helpdesk")
const contour = join(root, "contour")
afterAll(() => rmSync(root, { recursive: true, force: true }))

const github = { name: "github", url: "https://github.invalid/mcp" }
beforeEach(() => {
  state.bin = join(root, "bin")
  mkdirSync(state.bin, { recursive: true })
  for (const name of ["opencode", "qwen"]) writeFileSync(join(state.bin, name), "", { mode: 0o755 })
  for (const dir of [rt, helpdesk, contour]) mkdirSync(dir, { recursive: true })
  state.policies = { version: 1, servers: {} }
  state.credentials = { version: 1, servers: {} }
  state.nativeByProject = {
    "": [github],
    [rt]: [github, { name: "orders-docs", url: "https://orders-docs.invalid/mcp" }],
    [helpdesk]: [github],
    [contour]: [github, { name: "initin", url: "https://initin.invalid/mcp" }],
  }
})

const launch = (engine: AnyAcpEngine, cwd: string) =>
  resolveAcpLaunch({ engine, cwd, projectPath: cwd, model: "", secrets: {} as never, sessionName: "sc-1" })
const names = (servers: Array<Record<string, unknown>>) => servers.map((server) => server.name).sort()
const codexConfig = (env: Record<string, string>) => JSON.parse(env.CODEX_CONFIG ?? "{}")
const githubKey = mcpPolicyKey({ engine: "codex", origin: MCP_GLOBAL_ORIGIN, name: "github" })

describe("Codex launch under the policy", () => {
  it("no stored policy: today's servers and the provider's CODEX_CONFIG unchanged", async () => {
    const result = await launch("codex", rt)
    expect(names(result.mcpServers)).toEqual(["github", "interix", "orders-docs"])
    expect(codexConfig(result.env)).toEqual({ model_reasoning_effort: "high" })
  })

  it("a user-level server limited to the orders project: in rt as usual, disabled for Helpdesk's session", async () => {
    state.policies.servers[githubKey] = { scope: "projects", projects: [rt], auth: "shared" }
    const inRt = await launch("codex", rt)
    expect(names(inRt.mcpServers)).toContain("github")
    expect(codexConfig(inRt.env)).toEqual({ model_reasoning_effort: "high" })
    const inHelpdesk = await launch("codex", helpdesk)
    expect(names(inHelpdesk.mcpServers)).toEqual(["interix"])
    // The override joins the existing CODEX_CONFIG instead of replacing it.
    expect(codexConfig(inHelpdesk.env)).toEqual({ model_reasoning_effort: "high", "mcp_servers.github.enabled": false })
  })

  it("another project's server opened to Helpdesk is added to its session", async () => {
    state.policies.servers[mcpPolicyKey({ engine: "codex", origin: contour, name: "initin" })] = { scope: "projects", projects: [contour, helpdesk], auth: "shared" }
    expect(names((await launch("codex", helpdesk)).mcpServers)).toEqual(["github", "initin", "interix"])
    expect(names((await launch("codex", rt)).mcpServers)).not.toContain("initin")
  })

  it("per-project auth: orders's key as a header override, no server in a project without a key", async () => {
    state.policies.servers[githubKey] = { scope: "global", projects: [], auth: "per-project" }
    state.credentials.servers[githubKey] = { [rt]: { headers: { Authorization: "Bearer orders-key" }, updatedAt: 1 } }
    const inRt = await launch("codex", rt)
    expect(codexConfig(inRt.env)["mcp_servers.github.http_headers.Authorization"]).toBe("Bearer orders-key")
    expect(names(inRt.mcpServers)).toContain("github")
    const inHelpdesk = await launch("codex", helpdesk)
    expect(codexConfig(inHelpdesk.env)["mcp_servers.github.enabled"]).toBe(false)
    expect(names(inHelpdesk.mcpServers)).not.toContain("github")
  })
})

describe("other ACP engines under the policy", () => {
  it.each(["kimi", "opencode", "qwen", "acp:custom-agent"] as AnyAcpEngine[])("%s still gets only Gora's built-ins", async (engine) => {
    state.policies.servers[githubKey] = { scope: "global", projects: [], auth: "shared" }
    expect(names((await launch(engine, rt)).mcpServers)).toEqual(["interix"])
    expect(names((await launch(engine, helpdesk)).mcpServers)).toEqual(["interix"])
  })
})
