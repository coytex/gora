import { describe, expect, it } from "vitest"
import type { ContainerInfo } from "../containers"
import { buildServerStatus } from "../status"

describe("server status", () => {
  it("attributes containers to tasks and gives advice", async () => {
    const status = await buildServerStatus({
      memory: () => ({ totalMb: 40_000, availableMb: 3000, usedMb: 37_000, limitMb: 40_000, oomKills: 2 }),
      cpu: () => ({ cores: 32, load1: 50 }),
      pids: () => ({ current: 7000, max: 8192 }),
      containers: async (): Promise<ContainerInfo[]> => [
        { id: "a", name: "w31c-m4", image: "pg", status: "running", oomKilled: false, startedAt: null, labels: {}, paths: ["/w/c/app"] },
        { id: "b", name: "stray", image: "x", status: "running", oomKilled: false, startedAt: null, labels: { "gora.keep": "true" }, paths: [] },
      ],
      queue: () => ({ held: [], waiting: [{ id: "q", state: "waiting", position: 1, label: "e2e", owner: "", memMb: 6000, ageSeconds: 5, leaseSeconds: null }], limits: { maxSlots: 5, reserveMb: 4000, loadFactor: 1.5 } }),
      tasks: () => [{ id: "T9", title: "W31-C", worktreePath: "/w/c", status: "running" }],
    })
    expect(status.containers).toEqual([
      { name: "w31c-m4", image: "pg", status: "running", oomKilled: false, task: "W31-C (T9)", kept: false },
      { name: "stray", image: "x", status: "running", oomKilled: false, task: null, kept: true },
    ])
    expect(status.advice.join(" ")).toMatch(/Memory is tight/)
    expect(status.advice.join(" ")).toMatch(/saturated/)
    expect(status.advice.join(" ")).toMatch(/process budget/)
    expect(status.advice.join(" ")).toMatch(/killed 2/)
    expect(status.advice.join(" ")).toMatch(/1 job/)
  })
  it("works without docker", async () => {
    const status = await buildServerStatus({ memory: () => ({ totalMb: 1, availableMb: 1, usedMb: 0, limitMb: null, oomKills: 0 }), cpu: () => ({ cores: 1, load1: 0 }), pids: () => null, containers: () => null, queue: () => null, tasks: () => [] })
    expect(status.containers).toBeNull()
    expect(status.advice).toEqual([])
  })
  it("a scoped viewer sees only its own tasks' containers and its own slot labels", async () => {
    const status = await buildServerStatus({
      memory: () => ({ totalMb: 40_000, availableMb: 30_000, usedMb: 10_000, limitMb: 40_000, oomKills: 0 }),
      cpu: () => ({ cores: 32, load1: 1 }),
      pids: () => null,
      containers: async (): Promise<ContainerInfo[]> => [
        { id: "a", name: "mine", image: "pg", status: "running", oomKilled: false, startedAt: null, labels: {}, paths: ["/w/c/app"] },
        { id: "b", name: "foreign-secret-stack", image: "x", status: "running", oomKilled: false, startedAt: null, labels: {}, paths: ["/w/other"] },
      ],
      queue: () => ({
        held: [{ id: "h1", state: "held", position: null, label: "mine-e2e", owner: "chat-me", memMb: 1000, ageSeconds: 1, leaseSeconds: 60 },
          { id: "h2", state: "held", position: null, label: "their-label", owner: "chat-other", memMb: 1000, ageSeconds: 1, leaseSeconds: 60 }],
        waiting: [], limits: { maxSlots: 5, reserveMb: 4000, loadFactor: 1.5 },
      }),
      tasks: () => [{ id: "T9", title: "W31-C", worktreePath: "/w/c", status: "running" }],
    }, { chatId: "chat-me" })
    expect(status.containers?.map((c) => c.name)).toEqual(["mine"])
    expect(status.otherContainers).toBe(1)
    expect(status.queue?.held.map((h) => [h.label, h.owner])).toEqual([["mine-e2e", "chat-me"], ["", ""]])
  })
})
