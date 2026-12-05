/**
 * `system.status`: one cheap answer for the status bar under the window's
 * panels (src/shared/status-bar.ts): the process's memory, active runs, alive
 * terminals, the MCP servers of the last discovery and the connected servers.
 * It reads what the process already holds; nothing is probed, spawned or
 * written, so a client may poll it every few seconds. Counts and names only.
 */
import { getHeapStatistics } from "node:v8"
import type { SystemStatus } from "../../../../shared/status-bar"
import { getRunRegistry } from "../../runs/registry"
import { getServersService } from "../../servers"
import { terminalManager } from "../../terminal/manager"
import { withoutHubChats } from "../device-hub-filter"
import { publicProcedure, router, type Context } from "../index"
import { peekAllMcpConfig } from "./claude"
import { agentProcessesStatus } from "../../agent-processes/service"

export interface SystemStatusDependencies {
  now(): number
  memory(): SystemStatus["memory"]
  uptimeSec(): number
  /** Active runs the caller may see. */
  runs(ctx: Context): Array<{ parentRunId: string | null }>
  terminals(): number
  /** The last MCP discovery, however old; null before the first one. */
  mcp(): { at: number; servers: Array<{ name: string; status: string }> } | null
  servers(): Array<{ name: string; status: string }>
  /** The pid budget and the agent-process janitor's last numbers (cheap: a cgroup read, no scan). */
  processes(): NonNullable<SystemStatus["processes"]>
}

const defaults: SystemStatusDependencies = {
  now: () => Date.now(),
  memory: () => {
    const heap = getHeapStatistics()
    return { heapUsed: heap.used_heap_size, heapLimit: heap.heap_size_limit, rss: process.memoryUsage().rss }
  },
  uptimeSec: () => Math.round(process.uptime()),
  // A restricted device never learns about runs of chats it may not see.
  runs: (ctx) => withoutHubChats(ctx, getRunRegistry().listActive(), (run) => run.chatId),
  terminals: () => terminalManager.getAliveSessionCount(),
  mcp: () => {
    const cached = peekAllMcpConfig()
    if (!cached) return null
    return { at: cached.at, servers: cached.value.groups.flatMap((group) => group.mcpServers.map((server) => ({ name: server.name, status: String(server.status) }))) }
  },
  servers: () => getServersService().registry.listServers(),
  processes: () => {
    const status = agentProcessesStatus()
    return {
      pids: status.pids,
      agent: { groups: status.agent.groups, devServers: status.agent.devServers, threads: status.agent.threads },
      lastEviction: status.lastEviction ? { at: status.lastEviction.at, reason: status.lastEviction.reason, port: status.lastEviction.port, cmd: status.lastEviction.cmd } : null,
    }
  },
}

/** A part that cannot be read is left empty; the rest of the answer still arrives. */
function safe<T>(read: () => T, fallback: T): T {
  try {
    return read()
  } catch {
    return fallback
  }
}

export function readSystemStatus(ctx: Context, deps: SystemStatusDependencies = defaults): SystemStatus {
  const runs = safe(() => deps.runs(ctx), [])
  const discovery = safe(() => deps.mcp(), null)
  let mcp: SystemStatus["mcp"] = null
  if (discovery) {
    // The same server can be listed for several projects: one name, connected when any of its entries is.
    const byName = new Map<string, boolean>()
    for (const server of discovery.servers) byName.set(server.name, (byName.get(server.name) ?? false) || server.status === "connected")
    mcp = { connected: [...byName].filter(([, connected]) => connected).map(([name]) => name).sort(), total: byName.size, checkedAt: discovery.at }
  }
  // Server management is owner-only for agent tokens (routers/servers.ts): they get no list here either.
  const servers = ctx.identity?.kind === "agent" ? null : safe<SystemStatus["servers"]>(() => {
    const list = deps.servers()
    return { total: list.length, reachable: list.filter((server) => server.status === "reachable").length, names: list.map((server) => server.name) }
  }, null)
  return {
    at: deps.now(),
    memory: safe(() => deps.memory(), { heapUsed: 0, heapLimit: 0, rss: 0 }),
    uptimeSec: safe(() => deps.uptimeSec(), 0),
    runs: { active: runs.length, subagents: runs.filter((run) => run.parentRunId != null).length },
    terminals: safe(() => deps.terminals(), 0),
    mcp,
    servers,
    processes: safe(() => deps.processes(), { pids: null, agent: { groups: 0, devServers: 0, threads: 0 }, lastEviction: null }),
  }
}

export const createSystemProcedures = (deps: SystemStatusDependencies = defaults) => ({
  status: publicProcedure.query(({ ctx }): SystemStatus => readSystemStatus(ctx, deps)),
})

export const systemRouter = router(createSystemProcedures())
