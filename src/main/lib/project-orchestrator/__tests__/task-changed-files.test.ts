/**
 * What counts as a task's own changes (rt #1): `git status --porcelain -z` is parsed without trimming (the first
 * character of a ` M` path was eaten), and a task in the project folder is judged against what was modified before it.
 */
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { getTaskChangedFiles, isInsideGitRepo, parsePorcelainZ, snapshotTaskBaseline } from "../git"

describe("parsePorcelainZ", () => {
  it("keeps the first character of a modified path (the entry starts with a space)", () => {
    expect(parsePorcelainZ(" M WORKSPACE.md\0?? apps/agent-memory/a.ts\0")).toEqual(["WORKSPACE.md", "apps/agent-memory/a.ts"])
  })
  it("reads a rename as its new and old path", () => {
    expect(parsePorcelainZ("R  new name.ts\0old name.ts\0 M other.ts\0")).toEqual(["new name.ts", "old name.ts", "other.ts"])
  })
  it("returns nothing for a clean tree", () => {
    expect(parsePorcelainZ("")).toEqual([])
  })
})

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" })

describe("changed files of a task", () => {
  let dir = ""
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "gora-changed-"))
    git(dir, "init", "-q")
    git(dir, "config", "user.email", "t@example.com")
    git(dir, "config", "user.name", "t")
    mkdirSync(join(dir, "docs"))
    writeFileSync(join(dir, "WORKSPACE.md"), "one\n")
    writeFileSync(join(dir, "docs", "guide.md"), "one\n")
    git(dir, "add", ".")
    git(dir, "commit", "-qm", "start")
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it("recognises a git folder", () => {
    expect(isInsideGitRepo(dir)).toBe(true)
    expect(isInsideGitRepo(join(tmpdir(), "gora-no-such-folder-xyz"))).toBe(false)
  })

  it("lists a modified file with its whole name, and an untracked one", async () => {
    writeFileSync(join(dir, "WORKSPACE.md"), "two\n")
    writeFileSync(join(dir, "new.txt"), "x\n")
    expect(await getTaskChangedFiles(dir)).toEqual(["WORKSPACE.md", "new.txt"])
    git(dir, "checkout", "--", "WORKSPACE.md")
    rmSync(join(dir, "new.txt"))
  })

  it("does not count what was already modified before the task began, but counts what it changed after", async () => {
    writeFileSync(join(dir, "WORKSPACE.md"), "owner edit\n")
    writeFileSync(join(dir, "scratch.txt"), "owner scratch\n")
    const baseline = await snapshotTaskBaseline(dir)
    expect(Object.keys(baseline!.dirty).sort()).toEqual(["WORKSPACE.md", "scratch.txt"])
    // Nothing happened yet: the task has no changes of its own.
    expect(await getTaskChangedFiles(dir, null, baseline)).toEqual([])
    // The task edits one of those files again and a new one.
    writeFileSync(join(dir, "scratch.txt"), "task edit\n")
    writeFileSync(join(dir, "docs", "guide.md"), "task\n")
    expect(await getTaskChangedFiles(dir, null, baseline)).toEqual(["docs/guide.md", "scratch.txt"])
  })

  it("counts a commit the task made in the project folder", async () => {
    const baseline = await snapshotTaskBaseline(dir)
    writeFileSync(join(dir, "committed.txt"), "c\n")
    git(dir, "add", "committed.txt")
    git(dir, "commit", "-qm", "task commit")
    expect(await getTaskChangedFiles(dir, null, baseline)).toContain("committed.txt")
  })

  it("gives no baseline for a folder that is not a git repository", async () => {
    expect(await snapshotTaskBaseline(join(tmpdir(), "gora-no-such-folder-xyz"))).toBeNull()
  })
})

describe("changed files count from the task's own base, not from the main branch", () => {
  let dir = ""
  let start = ""
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "gora-changed-base-"))
    git(dir, "init", "-q")
    git(dir, "config", "user.email", "t@example.com")
    git(dir, "config", "user.name", "t")
    writeFileSync(join(dir, "root.txt"), "0\n")
    git(dir, "add", ".")
    git(dir, "commit", "-qm", "ancient")
    git(dir, "branch", "ancient")
    // What the project grew into before the task's worktree was made: hundreds of files the task never touched.
    mkdirSync(join(dir, "app"))
    for (let i = 0; i < 40; i += 1) writeFileSync(join(dir, "app", `f${i}.ts`), `${i}\n`)
    git(dir, "add", ".")
    git(dir, "commit", "-qm", "the project as the task found it")
    start = git(dir, "rev-parse", "HEAD").trim()
    writeFileSync(join(dir, "task.txt"), "mine\n")
    git(dir, "add", ".")
    git(dir, "commit", "-qm", "WIP of the task")
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it("a diff against a branch far behind lists the whole project (the 600 files)", async () => {
    expect((await getTaskChangedFiles(dir, "ancient")).length).toBe(41)
  })

  it("the recorded start commit lists only the task's own commits", async () => {
    expect(await getTaskChangedFiles(dir, "ancient", null, start)).toEqual(["task.txt"])
    expect(await getTaskChangedFiles(dir, null, null, start)).toEqual(["task.txt"])
  })

  it("a base that is no longer in the history is ignored: the branch decides", async () => {
    expect((await getTaskChangedFiles(dir, "ancient", null, "0123456789012345678901234567890123456789")).length).toBe(41)
  })
})

describe("changed files after the base branch was merged into the worktree", () => {
  it("lists only the task's files, not what the base branch gained", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gora-changed-merge-"))
    try {
      git(dir, "init", "-q", "-b", "main")
      git(dir, "config", "user.email", "t@example.com")
      git(dir, "config", "user.name", "t")
      writeFileSync(join(dir, "root.txt"), "0\n")
      git(dir, "add", ".")
      git(dir, "commit", "-qm", "start")
      const start = git(dir, "rev-parse", "HEAD").trim()
      git(dir, "checkout", "-q", "-b", "task")
      writeFileSync(join(dir, "task.txt"), "mine\n")
      git(dir, "add", ".")
      git(dir, "commit", "-qm", "task work")
      git(dir, "checkout", "-q", "main")
      for (let i = 0; i < 5; i += 1) writeFileSync(join(dir, `main${i}.txt`), `${i}\n`)
      git(dir, "add", ".")
      git(dir, "commit", "-qm", "main moved on")
      git(dir, "checkout", "-q", "task")
      git(dir, "merge", "-q", "--no-edit", "main")
      expect(await getTaskChangedFiles(dir, "main", null, start)).toEqual(["task.txt"])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
