/**
 * A project folder that is empty and not a git repository (a private «ciphernode»
 * style project): the changes router answers «not a repo» instead of failing with
 * INTERNAL_SERVER_ERROR ('fatal: not a git repository'). Real git, temp folders.
 */
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { listCommitFiles, listHistory, readChangesStatus } from "../status"

let root: string
let plain: string
let repo: string

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "gora-nongit-"))
  plain = join(root, "plain")
  repo = join(root, "repo")
  mkdirSync(plain)
  mkdirSync(repo)
  writeFileSync(join(repo, "a.txt"), "one\n")
  const env = {
    ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid",
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null",
  }
  for (const args of [["init", "-q", "-b", "main"], ["add", "-A"], ["commit", "-q", "-m", "first"]]) execFileSync("git", args, { cwd: repo, env })
  writeFileSync(join(repo, "b.txt"), "two\n")
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("changes.* for a folder that is not a git repository", () => {
  it("getStatus is empty and flagged notARepo", async () => {
    const status = await readChangesStatus(plain)
    expect(status.notARepo).toBe(true)
    expect([status.staged, status.unstaged, status.untracked, status.commits, status.againstBase].every((list) => list.length === 0)).toBe(true)
    expect(status.hasUpstream).toBe(false)
  })
  it("getHistory is an empty list", async () => {
    await expect(listHistory(plain, 10)).resolves.toEqual([])
  })
  it("getCommitFiles still fails on a folder that is not a repo (the router turns that into an empty list)", async () => {
    await expect(listCommitFiles(plain, "abcd1234")).rejects.toThrow(/not a git repository/i)
  })
  it("a missing folder is not an error either", async () => {
    await expect(listHistory(join(root, "gone"), 10)).resolves.toEqual([])
  })
})

describe("a real repository is unchanged", () => {
  it("reports its untracked file and history, without notARepo", async () => {
    const status = await readChangesStatus(repo)
    expect(status.notARepo).toBeUndefined()
    expect(status.untracked.map((f) => f.path)).toEqual(["b.txt"])
    const history = await listHistory(repo, 10)
    expect(history.map((c) => c.message)).toEqual(["first"])
  })
})
