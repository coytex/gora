import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ repo: "" }))
vi.mock("../../db", () => ({
  projects: {},
  getDatabase: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ path: state.repo }) }) }) }) }),
}))
vi.mock("drizzle-orm", () => ({ eq: () => null }))
vi.mock("../../project-branches/repo-root", () => ({ resolveRepoRoot: (p: string) => p }))

import { branchNameClash, branchNameFormatProblem, taskBranchProblem } from "../task-branch"

describe("branchNameFormatProblem", () => {
  it("accepts ordinary and namespaced names", () => {
    for (const name of ["feat/design-contract", "fix_1", "release-2026.12", "a/b/c"]) expect(branchNameFormatProblem(name)).toBeNull()
  })
  it("refuses what git refuses", () => {
    for (const name of ["", "-x", "a b", "a..b", "a@{b", "a//b", "/a", "a/", "a.", "@", "a.lock", "x/.hidden", "a~1", "a^", "a:b", "a?b", "a*", "a[b", "a\\b"]) {
      expect(branchNameFormatProblem(name), name).not.toBeNull()
    }
  })
})

describe("taskBranchProblem", () => {
  beforeAll(() => {
    state.repo = mkdtempSync(join(tmpdir(), "gora-branch-"))
    const git = (...args: string[]) => execFileSync("git", args, { cwd: state.repo, stdio: "ignore" })
    git("init", "-q", "-b", "main")
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init")
    git("branch", "feat/taken")
  })
  afterAll(() => rmSync(state.repo, { recursive: true, force: true }))

  it("is free for a new name and refuses an existing branch or a bad name", async () => {
    expect(await taskBranchProblem("p", "feat/design-contract")).toBeNull()
    expect(await taskBranchProblem("p", "feat/taken")).toMatch(/already exists/)
    expect(await taskBranchProblem("p", "bad name")).toMatch(/must not contain/)
  })

  it("refuses a file/directory clash with an existing branch, either way, and a case-only clash", async () => {
    expect(await taskBranchProblem("p", "feat/taken/sub")).toMatch(/cannot be created under/)
    expect(await taskBranchProblem("p", "feat")).toMatch(/cannot be a branch/)
    expect(await taskBranchProblem("p", "Feat/Taken")).toMatch(/letter case/)
    expect(await taskBranchProblem("p", "feat/other")).toBeNull()
  })

  it("fails closed when the project or the repository cannot be checked", async () => {
    const good = state.repo
    state.repo = ""
    expect(await taskBranchProblem("p", "feat/anything")).toMatch(/Cannot check/)
    state.repo = join(good, "missing-dir")
    expect(await taskBranchProblem("p", "feat/anything")).toMatch(/Cannot check/)
    state.repo = good
  })
})

describe("branchNameClash", () => {
  it("compares against a branch list", () => {
    expect(branchNameClash("a/b", ["main", "a"])).toMatch(/under/)
    expect(branchNameClash("a", ["a/b"])).toMatch(/cannot be a branch/)
    expect(branchNameClash("ab", ["a/b", "a"])).toBeNull()
  })
})
