/**
 * MCP servers an ACP session is launched with stay inside the chat's own
 * project: Codex gets the native `codex mcp list` of that project (looked up in
 * the project, never in another one) plus Gora's built-ins; Kimi, OpenCode,
 * Qwen and custom agents get only the built-ins; Cursor gets none (it reads its
 * own config). No project's servers ever reach another project's session.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  bin: "",
  snapshotCalls: [] as Array<{ lookupPath?: string | null }>,
  /** Native `codex mcp list` result per project directory. */
  nativeByProject: {} as Record<string, Array<{ name: string; url: string }>>,
}))

vi.mock("../../../agent-mcp/builtin-servers", () => ({
  getBuiltinMcpServersForAcp: () => [{ name: "interix", command: process.execPath, args: [], env: [] }],
}))
vi.mock("../../../claude/env", () => ({ getClaudeShellEnvironment: () => ({ PATH: state.bin }) }))
vi.mock("../../../claude-config", () => ({
  resolveProjectPathFromWorktree: (path: string) => path.replace(/\/worktrees\/[^/]+$/, ""),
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
  resolveCodexMcpSnapshot: async (params: { lookupPath?: string | null }) => {
    state.snapshotCalls.push(params)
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

import { resolveAcpLaunch, type AnyAcpEngine } from "../definitions"

const root = mkdtempSync(join(tmpdir(), "gora-acp-mcp-scope-"))
const rt = join(root, "orders")
const helpdesk = join(root, "Helpdesk")
afterAll(() => rmSync(root, { recursive: true, force: true }))

beforeEach(() => {
  state.snapshotCalls = []
  state.bin = join(root, "bin")
  mkdirSync(state.bin, { recursive: true })
  for (const name of ["opencode", "qwen", "cursor-agent"]) writeFileSync(join(state.bin, name), "", { mode: 0o755 })
  for (const dir of [rt, helpdesk, join(helpdesk, "worktrees", "wt-1")]) mkdirSync(dir, { recursive: true })
  // orders has its own servers (a project .mcp.json / trusted .codex/config.toml), Helpdesk has none.
  writeFileSync(join(rt, ".mcp.json"), JSON.stringify({ mcpServers: { "acme-memory": { command: "node", args: ["x.mjs"] } } }))
  state.nativeByProject = {
    [rt]: [{ name: "acme-memory", url: "http://acme.invalid/mcp" }],
    [helpdesk]: [],
  }
})

const launch = (engine: AnyAcpEngine, cwd: string, projectPath?: string) =>
  resolveAcpLaunch({ engine, cwd, ...(projectPath ? { projectPath } : {}), model: "", secrets: {} as never, sessionName: "sc-1" })
const names = (servers: Array<Record<string, unknown>>) => servers.map((server) => server.name).sort()

describe("Codex launch", () => {
  it("looks up MCP servers in the chat's own project only", async () => {
    const result = await launch("codex", helpdesk, helpdesk)
    expect(state.snapshotCalls.map((call) => call.lookupPath)).toEqual([helpdesk])
    expect(names(result.mcpServers)).toEqual(["interix"])
  })

  it("gets the project's own native servers in that project", async () => {
    const result = await launch("codex", rt, rt)
    expect(names(result.mcpServers)).toEqual(["acme-memory", "interix"])
  })

  it("resolves a worktree to its project, not to the worktree folder or another project", async () => {
    const result = await launch("codex", join(helpdesk, "worktrees", "wt-1"))
    expect(state.snapshotCalls.map((call) => call.lookupPath)).toEqual([helpdesk])
    expect(names(result.mcpServers)).not.toContain("acme-memory")
  })
})

describe("other ACP engines", () => {
  it.each(["kimi", "opencode", "qwen", "acp:custom-agent"] as AnyAcpEngine[])("%s gets only Gora's built-ins, in any project", async (engine) => {
    expect(names((await launch(engine, rt, rt)).mcpServers)).toEqual(["interix"])
    expect(names((await launch(engine, helpdesk, helpdesk)).mcpServers)).toEqual(["interix"])
    expect(state.snapshotCalls).toEqual([])
  })

  it("cursor gets no servers from Gora (it reads its own config)", async () => {
    expect((await launch("cursor", helpdesk, helpdesk)).mcpServers).toEqual([])
  })
})
