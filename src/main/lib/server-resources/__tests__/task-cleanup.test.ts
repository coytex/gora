import { mkdirSync, mkdtempSync, existsSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { readOomKills } from "../cgroup"

vi.mock("../../agent-processes/service", () => ({ stopAgentProcessesOfChat: vi.fn() }))

import { cleanupAfterTask, oomKillsSince, resetOomSamplesForTests, sampleOomKills } from "../task-cleanup"

describe("oom_kill counter", () => {
  it("reads memory.events", () => {
    expect(readOomKills((path) => (path.endsWith("memory.events") ? "low 0\nhigh 0\nmax 0\noom 3\noom_kill 2\n" : ""))).toBe(2)
    expect(readOomKills(() => { throw new Error("none") })).toBe(0)
  })
  beforeEach(() => resetOomSamplesForTests())
  it("reports kills since a run started", () => {
    let count = 5
    sampleOomKills(1000, () => count)
    count = 7
    sampleOomKills(5000, () => count)
    expect(oomKillsSince(2000, 6000, () => count)).toBe(2)
    expect(oomKillsSince(5500, 6000, () => count)).toBe(0)
  })
})

describe("cleanupAfterTask", () => {
  beforeEach(() => resetOomSamplesForTests())
  const core = () => {
    const buffer = Buffer.alloc(2 * 1024 * 1024)
    buffer.set([0x7f, 0x45, 0x4c, 0x46, 2, 1], 0)
    buffer.writeUInt16LE(4, 16)
    return buffer
  }
  it("stops processes, removes containers and cores, and explains an OOM", async () => {
    const worktree = mkdtempSync(join(tmpdir(), "wt-"))
    writeFileSync(join(worktree, "core"), core())
    const stopProcesses = vi.fn()
    const calls: string[][] = []
    const docker = async (args: string[]) => {
      calls.push(args)
      if (args[0] === "ps") return "a"
      if (args[0] === "inspect") return JSON.stringify([{ Id: "a", Name: "/stack", Config: { Image: "i", Labels: { "gora.task": "T" } }, State: { Status: "exited", OOMKilled: true }, Mounts: [] }])
      return ""
    }
    const result = await cleanupAfterTask({ taskId: "T", chatId: "chat", worktreePath: worktree, startedAt: 1, failed: true }, { stopProcesses, docker, oomSince: () => 2, keepRunning: () => false })
    expect(stopProcesses).toHaveBeenCalledWith("chat")
    expect(result.containersRemoved).toEqual(["stack"])
    expect(result.coreFilesRemoved).toBe(1)
    expect(existsSync(join(worktree, "core"))).toBe(false)
    expect(result.oomNote).toMatch(/oom_kill \+2/)
    expect(result.oomNote).toMatch(/stack/)
    expect(result.oomNote).toMatch(/gora-slot/)
  })
  it("leaves processes and containers of a keep-running worktree, still sweeps cores, no OOM note on success", async () => {
    const worktree = mkdtempSync(join(tmpdir(), "wt-"))
    mkdirSync(join(worktree, ".gora"))
    writeFileSync(join(worktree, ".gora", "keep-running"), "")
    writeFileSync(join(worktree, "core.77"), core())
    const stopProcesses = vi.fn()
    const docker = vi.fn(async () => "")
    const result = await cleanupAfterTask({ taskId: "T", chatId: "chat", worktreePath: worktree, failed: false }, { stopProcesses, docker, oomSince: () => 9, keepRunning: () => true })
    expect(stopProcesses).not.toHaveBeenCalled()
    expect(docker).not.toHaveBeenCalled()
    expect(result.coreFilesRemoved).toBe(1)
    expect(result.oomNote).toBeNull()
  })
})

describe("container attribution at task end", () => {
  const worktree = "/srv/wt/task-1"
  const mk = (startedAt = "2026-12-02T10:00:00.000Z") => {
    const calls: string[][] = []
    const docker = async (args: string[]) => {
      calls.push(args)
      if (args[0] === "ps") return "a"
      if (args[0] === "inspect") return JSON.stringify([{ Id: "a", Name: "/stack", Config: { Image: "i", Labels: {} }, State: { Status: "running", StartedAt: startedAt }, Mounts: [{ Source: `${worktree}/data` }] }])
      return ""
    }
    return { calls, docker }
  }
  const deps = (docker: (args: string[]) => Promise<string>) => ({ stopProcesses: vi.fn(), docker, oomSince: () => 0, keepRunning: () => false, lateSweepMs: 0 })
  it("a finished task keeps a path-attributed stack", async () => {
    const { calls, docker } = mk()
    const result = await cleanupAfterTask({ taskId: "T", chatId: "c", worktreePath: worktree }, deps(docker))
    expect(result.containersRemoved).toEqual([])
    expect(calls.some((c) => c[0] === "rm")).toBe(false)
  })
  it("a failed or cancelled task loses it", async () => {
    const { docker } = mk()
    const result = await cleanupAfterTask({ taskId: "T", chatId: "c", worktreePath: worktree, attributeByPath: true, startedAt: Date.parse("2026-12-02T09:00:00.000Z") }, deps(docker))
    expect(result.containersRemoved).toEqual(["stack"])
  })
  it("a stack that was already up before this run began is not removed by path", async () => {
    const { calls, docker } = mk("2026-12-02T08:00:00.000Z")
    const result = await cleanupAfterTask({ taskId: "T", chatId: "c", worktreePath: worktree, attributeByPath: true, startedAt: Date.parse("2026-12-02T09:00:00.000Z") }, deps(docker))
    expect(result.containersRemoved).toEqual([])
    expect(calls.some((c) => c[0] === "rm")).toBe(false)
  })
  it("without a known run start only labelled containers go", async () => {
    const { docker } = mk()
    const result = await cleanupAfterTask({ taskId: "T", chatId: "c", worktreePath: worktree, attributeByPath: true }, deps(docker))
    expect(result.containersRemoved).toEqual([])
  })
  it("blames only kills shortly before the failure", () => {
    resetOomSamplesForTests()
    let count = 1
    sampleOomKills(0, () => count)
    count = 2
    sampleOomKills(1_000, () => count)
    expect(oomKillsSince(0, 10 * 60_000, () => count)).toBe(0)
    expect(oomKillsSince(0, 60_000, () => count)).toBe(1)
  })
})
