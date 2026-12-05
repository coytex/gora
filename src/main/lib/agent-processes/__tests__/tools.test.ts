import { beforeEach, describe, expect, it, vi } from "vitest"
import type { AgentProcessGroup } from "../supervisor"

const state = vi.hoisted(() => ({
  groups: [] as unknown[],
  cap: { count: 0, cap: 4, full: false, hint: null as string | null },
  stop: vi.fn(async (_pgid: number, _reason: string, _scope?: unknown) => ({ ok: true }) as { ok: boolean; error?: string }),
}))
vi.mock("../../db", () => ({
  getSqlite: () => ({
    prepare: (sql: string) => ({ get: (id: string) => (id === "none" ? undefined : sql.includes("sub_chats") ? { projectId: "P" } : { projectId: "P" }) }),
  }),
}))
vi.mock("../service", () => ({
  listAgentProcesses: () => state.groups,
  getAgentProcessSupervisor: () => ({ capStatus: () => state.cap, stopByPgid: state.stop }),
}))

import { devServerCapRefusal, executeAgentProcessesTool } from "../tools"

const group = (over: Partial<AgentProcessGroup>): AgentProcessGroup => ({
  pgid: 500, leaderPid: 500, startTicks: 1, pids: [500], threads: 61, kind: "dev-server", cmd: "next dev -p 3001", cwd: "/w/frontend", ports: [3001],
  startedAt: Date.now() - 90 * 60_000, chatId: "me", projectId: "P", managed: false, inServerTree: false, idleMs: 40 * 60_000, protectedBy: null, ...over,
})

beforeEach(() => {
  state.groups = []
  state.cap = { count: 0, cap: 4, full: false, hint: null }
  state.stop.mockClear()
})

describe("agent_processes tool", () => {
  it("lists the project's processes with port, age, idle time, threads and owner, plus the cap", async () => {
    state.groups = [group({}), group({ pgid: 600, chatId: "other", protectedBy: "active" }), group({ pgid: 700, projectId: "ELSE" }), group({ pgid: 800, kind: "engine", protectedBy: "engine" })]
    state.cap = { count: 2, cap: 4, full: false, hint: null }
    const result = await executeAgentProcessesTool({ action: "list" }, { parent: { chatId: "me" } })
    expect(result).toMatchObject({ ok: true, devServers: 2, devServerLimit: 4 })
    const rows = result.processes as Array<Record<string, unknown>>
    expect(rows.map((row) => row.pgid)).toEqual([500, 600])
    expect(rows[0]).toMatchObject({ ports: [3001], threads: 61, startedBy: "this chat", ageMinutes: 90, idleMinutes: 40 })
    expect(rows[1]).toMatchObject({ startedBy: "another chat of the project", cannotStop: "belongs to a chat with a running turn" })
  })

  it("carries the hint when the project is full", async () => {
    state.cap = { count: 4, cap: 4, full: true, hint: "The project already has 4 dev servers running" }
    expect(await executeAgentProcessesTool({ action: "list" }, { parent: { chatId: "me" } })).toMatchObject({ hint: expect.stringContaining("already has 4") })
  })

  it("stops its own group, refuses another running chat's group, a database and a group of another project", async () => {
    state.groups = [group({}), group({ pgid: 600, chatId: "other", protectedBy: "active" }), group({ pgid: 650, protectedBy: "service" }), group({ pgid: 700, projectId: "ELSE" })]
    const ctx = { parent: { chatId: "me" } }
    expect(await executeAgentProcessesTool({ action: "stop", pgid: 500 }, ctx)).toEqual({ ok: true, stopped: 500 })
    expect(state.stop).toHaveBeenCalledWith(500, "agent", { projectId: "P" })
    expect(await executeAgentProcessesTool({ action: "stop", pgid: 600 }, ctx)).toMatchObject({ ok: false })
    expect(await executeAgentProcessesTool({ action: "stop", pgid: 650 }, ctx)).toMatchObject({ ok: false })
    expect(await executeAgentProcessesTool({ action: "stop", pgid: 700 }, ctx)).toMatchObject({ ok: false })
    expect(await executeAgentProcessesTool({ action: "stop" }, ctx)).toMatchObject({ ok: false })
    expect(state.stop).toHaveBeenCalledTimes(1)
  })

  it("refuses a Bash command that starts one more dev server in a full project, with the reason", () => {
    state.cap = { count: 4, cap: 4, full: true, hint: "The project already has 4 dev servers running." }
    expect(devServerCapRefusal("sub", "cd frontend && npm run dev")).toMatch(/already has 4 dev servers/)
    expect(devServerCapRefusal("sub", "git status")).toBeNull()
    expect(devServerCapRefusal("sub", undefined)).toBeNull()
    state.cap = { count: 1, cap: 4, full: false, hint: null }
    expect(devServerCapRefusal("sub", "npm run dev")).toBeNull()
  })
})
