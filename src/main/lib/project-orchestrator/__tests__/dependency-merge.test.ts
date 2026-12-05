import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { describeDependencyMerge, mergeDependencyWork } from "../git"

let root = ""
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@localhost", ...args], { cwd, encoding: "utf8" }).trim()

function worktree(branch: string): string {
  const path = join(root, `wt-${branch}`)
  git(join(root, "main"), "worktree", "add", "-b", branch, path)
  return path
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "gora-depmerge-"))
  const main = join(root, "main")
  execFileSync("git", ["init", "-b", "trunk", main])
  writeFileSync(join(main, "a.txt"), "base\n")
  git(main, "add", "."); git(main, "commit", "-m", "base")
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("a dependent task starts on its prerequisites' finished work", () => {
  it("merges a prerequisite's branch into the task's own worktree and leaves the main branch alone", async () => {
    const dep = worktree("dep-api")
    writeFileSync(join(dep, "api.txt"), "api\n")
    git(dep, "add", "."); git(dep, "commit", "-m", "api")
    const task = worktree("task-ui")
    const result = await mergeDependencyWork(task, [{ title: "API", branch: "dep-api", worktreePath: dep }])
    expect(result).toEqual({ merged: ["API"], failed: [], uncommitted: [], withoutBranch: [] })
    expect(readFileSync(join(task, "api.txt"), "utf8")).toBe("api\n")
    expect(existsSync(join(root, "main", "api.txt"))).toBe(false)
    // A task still at the base just takes the prerequisite's commits (a fast-forward).
    expect(git(task, "log", "-1", "--format=%s")).toBe("api")
    expect(describeDependencyMerge(result)).toContain('merged into this worktree: "API". Build on it.')
  })

  it("aborts a conflicting merge, leaves the worktree clean and says which branch to merge by hand", async () => {
    const dep = worktree("dep-conflict")
    writeFileSync(join(dep, "a.txt"), "from dep\n")
    git(dep, "add", "."); git(dep, "commit", "-m", "dep a")
    const task = worktree("task-conflict")
    writeFileSync(join(task, "a.txt"), "from task\n")
    git(task, "add", "."); git(task, "commit", "-m", "task a")
    const result = await mergeDependencyWork(task, [{ title: "Conflicting", branch: "dep-conflict", worktreePath: dep }])
    expect(result.merged).toEqual([])
    expect(result.failed).toEqual([expect.objectContaining({ title: "Conflicting", branch: "dep-conflict" })])
    expect(git(task, "status", "--porcelain")).toBe("")
    expect(readFileSync(join(task, "a.txt"), "utf8")).toBe("from task\n")
    expect(describeDependencyMerge(result)).toContain("git merge dep-conflict yourself")
  })

  it("reports uncommitted work and a prerequisite without a branch, and merges the rest", async () => {
    const dep = worktree("dep-dirty")
    writeFileSync(join(dep, "dirty.txt"), "not committed\n")
    const task = worktree("task-dirty")
    const result = await mergeDependencyWork(task, [
      { title: "Dirty", branch: "dep-dirty", worktreePath: dep },
      { title: "In the project folder", branch: null, worktreePath: null },
    ])
    expect(result.merged).toEqual(["Dirty"])
    expect(result.uncommitted).toEqual([{ title: "Dirty", worktreePath: dep }])
    expect(result.withoutBranch).toEqual(["In the project folder"])
    const note = describeDependencyMerge(result)!
    expect(note).toContain("left uncommitted changes")
    expect(note).toContain("worked without a branch of its own")
    expect(describeDependencyMerge({ merged: [], failed: [], uncommitted: [], withoutBranch: [] })).toBeNull()
  })
})
