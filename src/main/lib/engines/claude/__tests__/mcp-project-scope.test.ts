/**
 * The MCP servers of a Claude turn are the user-level ones plus the turn's own
 * project's (its `.mcp.json` and its `~/.claude.json` projects entry), never
 * another project's — even after the settings discovery probed every project.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"

const home = await vi.hoisted(async () => {
  // os.homedir() follows $HOME; set it before claude-config computes its paths.
  const fs = await import("node:fs")
  const os = await import("node:os")
  const path = await import("node:path")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gora-claude-mcp-scope-"))
  process.env.HOME = dir
  return dir
})

vi.mock("../../../../runtime", () => ({ getRuntime: () => ({ host: { paths: { claudeSessions: join(home, "sessions") } } }) }))
vi.mock("../../../db", () => ({ getDatabase: () => { throw new Error("no database in this test") } }))
vi.mock("../../../claude/launch", () => ({ clearClaudeQueryCache: () => {} }))
vi.mock("../../../mcp-auth", () => ({ ensureMcpTokensFresh: async (servers: unknown) => servers }))
vi.mock("../../../plugins", () => ({ discoverPluginMcpServers: async () => [] }))
vi.mock("../../../trpc/routers/claude-settings", () => ({ getApprovedPluginMcpServers: async () => [], getEnabledPlugins: async () => [] }))
vi.mock("../../../log", () => ({ createLogger: () => ({ debug() {}, info() {}, warn() {}, error() {} }) }))
vi.mock("../../../agent-mcp/builtin-servers", () => ({ getBuiltinMcpServersRecord: () => ({}) }))
vi.mock("../../../life/locked-turn", () => ({ isLockedTurn: () => false, LOCKED_UNSUPPORTED_MESSAGE: "locked" }))
vi.mock("../../../life/mcp-server", () => ({ createGoraLifeMcpServer: async () => ({ type: "sdk", name: "gora-life" }) }))
vi.mock("../../../project-orchestrator/tools", () => ({
  PROJECT_MCP_SERVER_NAME: "gora-project",
  createProjectMcpServer: async () => ({ type: "sdk", name: "gora-project" }),
}))
vi.mock("../../../subagents/managed-tools", () => ({
  MANAGED_SUBAGENT_MCP_SERVER_NAME: "gora-subagents",
  createManagedClaudeMcpServer: async () => ({ type: "sdk", name: "gora-subagents" }),
}))

import { mcpCacheKey, resolveUserMcpServers, workingMcpServers } from "../config"
import { resolveClaudeTurnMcpServers } from "../mcp"

const rt = join(home, "work", "orders")
const contour = join(home, "work", "contour")
const helpdesk = join(home, "work", "Helpdesk")
afterAll(() => rmSync(home, { recursive: true, force: true }))

const http = (name: string) => ({ type: "http", url: `https://${name}.invalid/mcp` })

beforeEach(() => {
  workingMcpServers.clear()
  for (const dir of [rt, contour, helpdesk]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(home, ".claude.json"), JSON.stringify({
    mcpServers: { "user-wide": http("user-wide") },
    projects: {
      [rt]: { mcpServers: { "orders-local": http("orders-local") } },
      [contour]: { mcpServers: { "contour-local": http("contour-local") } },
    },
  }))
  writeFileSync(join(rt, ".mcp.json"), JSON.stringify({ mcpServers: { "acme-memory": http("acme"), context7: http("context7") } }))
  writeFileSync(join(contour, ".mcp.json"), JSON.stringify({ mcpServers: { "initin-memory": { command: "node", args: ["/Users/someone/initin-mcp.mjs"] } } }))
})

const turn = (projectPath: string) => ({
  input: { projectPath, subChatId: "sc-1", chatId: "chat-1", mode: "agent" },
  run: { runId: "run-1", abortController: new AbortController() },
  scope: { cwd: projectPath, hub: false, document: false },
}) as never

describe("Claude turn MCP servers", () => {
  it("a project without its own servers gets only the user-level ones and Gora's", async () => {
    const { mcpServers } = await resolveClaudeTurnMcpServers(turn(helpdesk), undefined)
    expect(Object.keys(mcpServers).sort()).toEqual(["gora-project", "gora-subagents", "user-wide"])
  })

  it("a project gets its own servers and none of another project's", async () => {
    const { mcpServers } = await resolveClaudeTurnMcpServers(turn(rt), undefined)
    expect(Object.keys(mcpServers).sort()).toEqual(["acme-memory", "context7", "gora-project", "gora-subagents", "orders-local", "user-wide"])
    expect(mcpServers).not.toHaveProperty("initin-memory")
    expect(mcpServers).not.toHaveProperty("contour-local")
  })

  it("stays scoped after the settings discovery marked every project's servers as working", async () => {
    for (const name of ["acme-memory", "context7", "orders-local"]) workingMcpServers.set(mcpCacheKey(rt, name), true)
    workingMcpServers.set(mcpCacheKey(contour, "contour-local"), true)
    workingMcpServers.set(mcpCacheKey(null, "user-wide"), true)
    expect(Object.keys(await resolveUserMcpServers(helpdesk))).toEqual(["user-wide"])
    expect(Object.keys(await resolveUserMcpServers(contour)).sort()).toEqual(["contour-local", "initin-memory", "user-wide"])
  })
})
