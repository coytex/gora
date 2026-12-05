/**
 * Two answers of the changes router that used to be wrong on the server:
 * the file list of a merge commit (always empty: task branches land in the
 * project branch as merge commits) and the branches of a chat that does not
 * run in a git repository (an INTERNAL_SERVER_ERROR instead of "none").
 * Real git in a temporary repository.
 */
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { listBranches } from "../branches"
import { listCommitFiles } from "../status"

let root: string
let repo: string
let mergeCommit: string
let plainCommit: string

function git(...args: string[]): string {
  return execFileSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid",
      GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null",
    },
  }).trim()
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "gora-git-"))
  repo = join(root, "repo")
  mkdirSync(repo)
  git("init", "-q", "-b", "main")
  writeFileSync(join(repo, "base.txt"), "one\n")
  git("add", "-A")
  git("commit", "-q", "-m", "base")

  // A task branch: one new file, one changed file.
  git("checkout", "-q", "-b", "task/t1")
  writeFileSync(join(repo, "feature.txt"), "a\nb\nc\n")
  writeFileSync(join(repo, "base.txt"), "one\ntwo\n")
  git("add", "-A")
  git("commit", "-q", "-m", "task work")

  // Meanwhile the project branch moved on, so the merge is a real merge.
  git("checkout", "-q", "main")
  writeFileSync(join(repo, "main-only.txt"), "main\n")
  git("add", "-A")
  git("commit", "-q", "-m", "main work")
  plainCommit = git("rev-parse", "HEAD")

  git("merge", "-q", "--no-ff", "--no-edit", "task/t1")
  mergeCommit = git("rev-parse", "HEAD")
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

describe("files of a commit", () => {
  it("lists what a merge commit brought into the branch (against its first parent)", async () => {
    expect(git("rev-list", "--parents", "-n", "1", mergeCommit).split(" ")).toHaveLength(3)
    const files = await listCommitFiles(repo, mergeCommit)
    expect(files.map((file) => [file.path, file.status, file.additions, file.deletions]).sort()).toEqual([
      ["base.txt", "modified", 1, 0],
      ["feature.txt", "added", 3, 0],
    ])
  })

  it("accepts an abbreviated merge commit id", async () => {
    const files = await listCommitFiles(repo, mergeCommit.slice(0, 7))
    expect(files.map((file) => file.path).sort()).toEqual(["base.txt", "feature.txt"])
  })

  it("still lists the files of an ordinary commit", async () => {
    const files = await listCommitFiles(repo, plainCommit)
    expect(files.map((file) => [file.path, file.status, file.additions])).toEqual([["main-only.txt", "added", 1]])
  })
})

describe("branches of a chat folder", () => {
  it("lists the branches of a repository", async () => {
    const branches = await listBranches(repo)
    expect(branches.current).toBe("main")
    expect(branches.local.map((entry) => entry.branch).sort()).toEqual(["main", "task/t1"])
  })

  it("answers with no branches for a folder that is not a git repository", async () => {
    const plain = join(root, "plain-folder")
    mkdirSync(plain)
    expect(await listBranches(plain)).toEqual({ current: "", local: [], remote: [], defaultBranch: "main", checkedOutBranches: {} })
  })

  it("answers with no branches for a folder that no longer exists", async () => {
    expect(await listBranches(join(root, "gone"))).toEqual({ current: "", local: [], remote: [], defaultBranch: "main", checkedOutBranches: {} })
  })
})
