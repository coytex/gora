/**
 * Claude turns under Gora's MCP policy (Settings → MCP → «Где работает» /
 * «Авторизация»): a turn in project X gets a server only if it is global or X
 * is selected, with X's own credential under per-project auth; the engine
 * config files are read, never rewritten.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { McpCredentialFile, McpPolicyFile } from "../../../mcp-policy/policy"

const home = await vi.hoisted(async () => {
  const fs = await import("node:fs")
  const os = await import("node:os")
  const path = await import("node:path")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gora-claude-mcp-policy-"))
  process.env.HOME = dir
  return dir
})

const state = vi.hoisted(() => ({
  policies: { version: 1, servers: {} } as McpPolicyFile,
  credentials: { version: 1, servers: {} } as McpCredentialFile,
}))

vi.mock("../../../../runtime", () => ({ getRuntime: () => ({ host: { paths: { claudeSessions: join(home, "sessions") } } }) }))
vi.mock("../../../db", () => ({ getDatabase: () => { throw new Error("no database in this test") } }))
vi.mock("../../../claude/launch", () => ({ clearClaudeQueryCache: () => {} }))
vi.mock("../../../mcp-auth", () => ({ ensureMcpTokensFresh: async (servers: unknown) => servers }))
vi.mock("../../../plugins", () => ({ discoverPluginMcpServers: async () => [] }))
vi.mock("../../../trpc/routers/claude-settings", () => ({ getApprovedPluginMcpServers: async () => [], getEnabledPlugins: async () => [] }))
vi.mock("../../../log", () => ({ createLogger: () => ({ debug() {}, info() {}, warn() {}, error() {} }) }))
vi.mock("../../../mcp-policy/store", () => ({
  loadMcpPolicyState: async () => ({ policies: structuredClone(state.policies), credentials: structuredClone(state.credentials) }),
  getMcpCredentialStore: () => ({ set: async () => {} }),
}))

import { MCP_GLOBAL_ORIGIN, mcpPolicyKey } from "../../../../../shared/mcp-policy"
import { workingMcpServers, resolveUserMcpServers } from "../config"

const rt = join(home, "work", "orders")
const helpdesk = join(home, "work", "Helpdesk")
afterAll(() => rmSync(home, { recursive: true, force: true }))

const http = (name: string, extra: Record<string, unknown> = {}) => ({ type: "http", url: `https://${name}.invalid/mcp`, ...extra })
const claudeJson = () => JSON.stringify({
  numStartups: 7,
  mcpServers: {
    "user-wide": http("user-wide"),
    linear: http("linear", { headers: { Authorization: "Bearer shared" }, _oauth: { accessToken: "shared" } }),
  },
  projects: { [rt]: { mcpServers: { "orders-local": http("orders-local") }, allowedTools: ["Bash"] } },
})
const names = async (projectPath: string) => Object.keys(await resolveUserMcpServers(projectPath)).sort()

beforeEach(() => {
  workingMcpServers.clear()
  state.policies = { version: 1, servers: {} }
  state.credentials = { version: 1, servers: {} }
  for (const dir of [rt, helpdesk]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(home, ".claude.json"), claudeJson())
  writeFileSync(join(rt, ".mcp.json"), JSON.stringify({ mcpServers: { "acme-memory": http("acme") } }))
})

describe("Claude turn MCP servers under the policy", () => {
  it("without a stored policy every server keeps its current scope", async () => {
    expect(await names(rt)).toEqual(["acme-memory", "linear", "orders-local", "user-wide"])
    expect(await names(helpdesk)).toEqual(["linear", "user-wide"])
  })

  it("a user-level server limited to selected projects runs only in them", async () => {
    state.policies.servers[mcpPolicyKey({ engine: "claude", origin: MCP_GLOBAL_ORIGIN, name: "user-wide" })] = { scope: "projects", projects: [rt], auth: "shared" }
    expect(await names(rt)).toContain("user-wide")
    expect(await names(helpdesk)).not.toContain("user-wide")
  })

  it("a project's server made global reaches other projects with its definition from that project", async () => {
    state.policies.servers[mcpPolicyKey({ engine: "claude", origin: rt, name: "acme-memory" })] = { scope: "global", projects: [], auth: "shared" }
    const servers = await resolveUserMcpServers(helpdesk)
    expect(servers["acme-memory"]).toEqual(http("acme"))
  })

  it("a project's server unticked from its own project leaves it", async () => {
    state.policies.servers[mcpPolicyKey({ engine: "claude", origin: rt, name: "orders-local" })] = { scope: "projects", projects: [helpdesk], auth: "shared" }
    expect(await names(rt)).not.toContain("orders-local")
    expect(await names(helpdesk)).toContain("orders-local")
  })

  it("per-project auth: the project's own token, and no server where there is none", async () => {
    const key = mcpPolicyKey({ engine: "claude", origin: MCP_GLOBAL_ORIGIN, name: "linear" })
    state.policies.servers[key] = { scope: "global", projects: [], auth: "per-project" }
    state.credentials.servers[key] = { [rt]: { oauth: { accessToken: "orders-token" }, updatedAt: 1 } }
    const rtServers = await resolveUserMcpServers(rt)
    expect(rtServers.linear).toEqual({ type: "http", url: "https://linear.invalid/mcp", headers: { Authorization: "Bearer orders-token" } })
    expect(await names(helpdesk)).not.toContain("linear")
  })

  it("resolution never rewrites ~/.claude.json or .mcp.json", async () => {
    state.policies.servers[mcpPolicyKey({ engine: "claude", origin: rt, name: "acme-memory" })] = { scope: "global", projects: [], auth: "shared" }
    await resolveUserMcpServers(helpdesk)
    await resolveUserMcpServers(rt)
    expect(readFileSync(join(home, ".claude.json"), "utf-8")).toBe(claudeJson())
    expect(JSON.parse(readFileSync(join(rt, ".mcp.json"), "utf-8"))).toEqual({ mcpServers: { "acme-memory": http("acme") } })
  })
})
