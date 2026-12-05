import { describe, expect, it, vi } from "vitest"

vi.mock("../../../runs/registry", () => ({ getRunRegistry: () => ({ listActive: () => [] }) }))
vi.mock("../../../servers", () => ({ getServersService: () => ({ registry: { listServers: () => [] } }) }))
vi.mock("../../../terminal/manager", () => ({ terminalManager: { getAliveSessionCount: () => 0 } }))
vi.mock("../../device-hub-filter", () => ({ withoutHubChats: (_ctx: unknown, items: unknown[]) => items }))
vi.mock("../claude", () => ({ peekAllMcpConfig: () => null }))

import { createHeadlessContext, createLocalRendererContext, router, type Context } from "../../index"
import { createSystemProcedures, readSystemStatus, type SystemStatusDependencies } from "../system"

const deps = (over: Partial<SystemStatusDependencies> = {}): SystemStatusDependencies => ({
  now: () => 1000,
  memory: () => ({ heapUsed: 300, heapLimit: 1000, rss: 500 }),
  uptimeSec: () => 60,
  runs: () => [{ parentRunId: null }, { parentRunId: "r1" }, { parentRunId: null }],
  terminals: () => 4,
  mcp: () => ({ at: 900, servers: [
    { name: "blender", status: "connected" },
    { name: "figma", status: "needs-auth" },
    { name: "blender", status: "failed" },
    { name: "atlas", status: "connected" },
  ] }),
  servers: () => [{ name: "prod", status: "reachable" }, { name: "stage", status: "unknown" }],
  processes: () => ({ pids: { current: 503, max: 2048, share: 503 / 2048 }, agent: { groups: 2, devServers: 1, threads: 60 }, lastEviction: null }),
  ...over,
})
const local = () => createLocalRendererContext({ getWindow: () => null, windowId: null })

describe("system.status", () => {
  it("answers with counts and names in one query", async () => {
    const caller = router(createSystemProcedures(deps())).createCaller(local())
    expect(await caller.status()).toEqual({
      at: 1000,
      memory: { heapUsed: 300, heapLimit: 1000, rss: 500 },
      uptimeSec: 60,
      runs: { active: 3, subagents: 1 },
      terminals: 4,
      mcp: { connected: ["atlas", "blender"], total: 3, checkedAt: 900 },
      servers: { total: 2, reachable: 1, names: ["prod", "stage"] },
      processes: { pids: { current: 503, max: 2048, share: 503 / 2048 }, agent: { groups: 2, devServers: 1, threads: 60 }, lastEviction: null },
    })
  })

  it("carries the pid budget and the janitor's last eviction, and survives a failed read", () => {
    const eviction = { at: 900, reason: "pids", port: 3000, cmd: "next dev" }
    expect(readSystemStatus(local(), deps({ processes: () => ({ pids: { current: 1700, max: 2048, share: 0.83 }, agent: { groups: 9, devServers: 8, threads: 500 }, lastEviction: eviction }) })).processes).toMatchObject({ pids: { current: 1700, max: 2048 }, lastEviction: eviction })
    const fail = () => { throw new Error("no cgroup") }
    expect(readSystemStatus(local(), deps({ processes: fail })).processes).toEqual({ pids: null, agent: { groups: 0, devServers: 0, threads: 0 }, lastEviction: null })
  })

  it("reports no MCP item before the first discovery and never starts one", () => {
    const mcp = vi.fn(() => null)
    expect(readSystemStatus(local(), deps({ mcp })).mcp).toBeNull()
    expect(mcp).toHaveBeenCalledTimes(1)
  })

  it("keeps answering when one part cannot be read", () => {
    const fail = () => { throw new Error("not ready") }
    const status = readSystemStatus(createHeadlessContext("test"), deps({ runs: fail, terminals: fail, mcp: fail, servers: fail }))
    expect(status).toMatchObject({ runs: { active: 0, subagents: 0 }, terminals: 0, mcp: null, servers: null, memory: { heapUsed: 300 } })
  })

  it("gives an agent token no server list", () => {
    const agent = { ...createHeadlessContext("test"), identity: { kind: "agent", tokenId: "t", scopes: [] } } as Context
    expect(readSystemStatus(agent, deps()).servers).toBeNull()
  })

  it("reads real process memory by default", async () => {
    const status = await router(createSystemProcedures()).createCaller(local()).status()
    expect(status.memory.heapUsed).toBeGreaterThan(0)
    expect(status.memory.heapLimit).toBeGreaterThan(status.memory.heapUsed)
    expect(status).toMatchObject({ runs: { active: 0, subagents: 0 }, terminals: 0, mcp: null, servers: { total: 0, reachable: 0, names: [] } })
  })
})
