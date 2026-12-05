import { describe, expect, it } from "vitest"
import { belongsToTask, listContainers, removeTaskContainers, type DockerRunner } from "../containers"

const inspectOf = (entries: Array<Record<string, unknown>>) => JSON.stringify(entries)
const entry = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ Id: id, Name: `/${name}`, Config: { Image: "img", Labels: {}, ...(extra.Config as object) }, State: { Status: "running", OOMKilled: false, ...(extra.State as object) }, Mounts: extra.Mounts ?? [] })

function runner(entries: Array<Record<string, unknown>>, calls: string[][]): DockerRunner {
  return async (args) => {
    calls.push(args)
    if (args[0] === "ps") return entries.map((item) => item.Id).join("\n")
    if (args[0] === "inspect") return inspectOf(entries)
    return ""
  }
}

describe("task containers", () => {
  const task = { id: "T1", worktreePath: "/srv/w/task-1" }
  it("attributes by label, mount and compose directory", async () => {
    const entries = [
      entry("a", "by-mount", { Mounts: [{ Source: "/srv/w/task-1/app" }] }),
      entry("b", "by-compose", { Config: { Labels: { "com.docker.compose.project.working_dir": "/srv/w/task-1" } } }),
      entry("c", "by-label", { Config: { Labels: { "gora.task": "T1" } } }),
      entry("d", "other-task", { Mounts: [{ Source: "/srv/w/task-10/app" }] }),
      entry("e", "label-elsewhere", { Config: { Labels: { "gora.task": "T2" } }, Mounts: [{ Source: "/srv/w/task-1" }] }),
    ]
    const all = await listContainers(runner(entries, []))
    expect(all.filter((container) => belongsToTask(container, task)).map((container) => container.name)).toEqual(["by-mount", "by-compose", "by-label"])
  })
  it("removes the task's containers, keeps gora.keep and reports OOM", async () => {
    const calls: string[][] = []
    const entries = [
      entry("a", "mine", { Mounts: [{ Source: "/srv/w/task-1" }], State: { Status: "exited", OOMKilled: true } }),
      entry("b", "kept", { Mounts: [{ Source: "/srv/w/task-1" }], Config: { Labels: { "gora.keep": "true" } } }),
      entry("c", "foreign", { Mounts: [{ Source: "/srv/w/x" }] }),
    ]
    const result = await removeTaskContainers(task, runner(entries, calls))
    expect(result).toEqual({ removed: ["mine"], oomKilled: ["mine"] })
    expect(calls.filter((call) => call[0] === "rm")).toEqual([["rm", "-f", "a"]])
  })
  it("a task without a worktree matches only by label", () => {
    const container = { id: "a", name: "n", image: "i", status: "running", oomKilled: false, startedAt: null, labels: {}, paths: ["/srv/w/task-1"] }
    expect(belongsToTask(container, { id: "T1", worktreePath: null })).toBe(false)
  })
  it("survives an unreachable docker", async () => {
    const result = await removeTaskContainers(task, async () => { throw new Error("down") })
    expect(result).toEqual({ removed: [], oomKilled: [] })
  })
})
