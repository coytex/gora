/**
 * A plugin's server that only Gora's hub talks to (`access: "hub"`) is never handed to an engine: not as a Claude run-config server, not
 * as an ACP session server, not to the API engines' MCP client. The hub reads it through `{ hub: "only" }` under the same MCP policy,
 * and it follows its plugin's switch.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const enabled = vi.hoisted(() => ({ list: [] as string[] }))
vi.mock("../../trpc/routers/claude-settings", () => ({ getEnabledPlugins: async () => enabled.list }))
const policy = vi.hoisted(() => ({ servers: {} as Record<string, { scope: "global" | "projects"; projects: string[]; auth: "shared" | "per-project" }> }))
vi.mock("../../mcp-policy/store", () => ({ loadMcpPolicyState: async () => ({ policies: { servers: policy.servers }, credentials: { servers: {} } }) }))

import { createMcpRegistry } from "../mcp-registry"

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "gora-hub-active-")); enabled.list = []; policy.servers = {}; vi.stubEnv("GORA_PLUGIN_MCP_REGISTRY", join(dir, "registry.json")) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.unstubAllEnvs(); vi.resetModules() })

async function seeded() {
  await createMcpRegistry(join(dir, "registry.json")).register([
    { name: "ext-juice-juice", hubName: "juice", owner: "ext:juice", transport: "http", url: "https://api.tryjuice.ai/mcp", access: "hub", auth: { kind: "oauth" } },
    { name: "plain", owner: "mp:kit", transport: "http", url: "https://mcp.example.com/mcp" },
    { name: "memory", owner: "catalog:memory", transport: "stdio", command: "npx", args: ["-y", "memory@1.0.0"] },
  ])
  enabled.list = ["ext:juice", "mp:kit"]
  return import("../active")
}

describe("hub servers and the engines", () => {
  it("are not given to Claude, to ACP agents or to the API engines' client", async () => {
    const { activeGoraMcpServers, goraMcpForClaude, withGoraMcpForAcp, goraMcpFingerprint } = await seeded()
    expect((await activeGoraMcpServers()).map((server) => server.name).sort()).toEqual(["memory", "plain"])
    expect((await goraMcpForClaude()).map((server) => server.name).sort()).toEqual(["memory", "plain"])
    const acp = await withGoraMcpForAcp([], null)
    expect(acp.map((server) => server.name).sort()).toEqual(["memory", "plain"])
    expect(JSON.stringify([await goraMcpForClaude(), acp])).not.toMatch(/tryjuice|ext-juice|ext:juice/)
    expect(goraMcpFingerprint(acp as never)).toMatch(/^:plugins-/)
    expect((await activeGoraMcpServers({ projectPath: "/work/one" })).map((server) => server.name).sort()).toEqual(["memory", "plain"])
  })
  it("are what the hub reads with { hub: \"only\" }, and they follow the plugin's switch", async () => {
    const { activeGoraMcpServers } = await seeded()
    expect((await activeGoraMcpServers({ hub: "only" })).map((server) => server.name)).toEqual(["ext-juice-juice"])
    enabled.list = ["mp:kit"]
    expect(await activeGoraMcpServers({ hub: "only" })).toEqual([])
  })
  it("answer to Gora's MCP policy per project, under the plugin's own origin", async () => {
    const { activeGoraMcpServers } = await seeded()
    policy.servers = { "claude::plugin:ext:juice::ext-juice-juice": { scope: "projects", projects: ["/work/one"], auth: "shared" } }
    expect((await activeGoraMcpServers({ projectPath: "/work/one", hub: "only" })).map((server) => server.name)).toEqual(["ext-juice-juice"])
    expect(await activeGoraMcpServers({ projectPath: "/work/two", hub: "only" })).toEqual([])
  })
})
