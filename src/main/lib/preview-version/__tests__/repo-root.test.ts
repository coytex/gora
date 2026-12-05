import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { forgetRepoRoots } from "../../project-branches/repo-root"
import { acceptVersion, forgetMainFacts, gitRootOf, hasOwnCopy, inspectVersion, memoryVersionStore } from "../git"

/** A project whose folder only holds its repository: <project>/code is the checkout, chat copies are linked worktrees. */
describe("a project whose git repo is a sub-folder", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "gora-subrepo-")))
  const code = join(root, "code")
  const copy = join(root, "worktrees", "chat1")
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim()

  beforeAll(() => {
    mkdirSync(code, { recursive: true })
    writeFileSync(join(code, "a.txt"), "a\n")
    git(code, "init", "-q", "-b", "beta")
    git(code, "add", "-A")
    git(code, "commit", "-qm", "first")
    mkdirSync(join(root, "worktrees"), { recursive: true })
    git(code, "worktree", "add", "-q", "-b", "chat1", copy)
    forgetRepoRoots()
    forgetMainFacts()
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it("asks git where the repository is, not at the project folder", async () => {
    const target = { chatId: "c1", projectPath: root, repoRoot: code, worktreePath: root }
    expect(gitRootOf(target)).toBe(code)
    expect(gitRootOf({ projectPath: root })).toBe(root)
    const before = await inspectVersion({ chatId: "c1", projectPath: root, worktreePath: root }, memoryVersionStore())
    expect(before.mainBranch).toBeNull()
    forgetMainFacts()
    const info = await inspectVersion(target, memoryVersionStore())
    expect(info).toMatchObject({ state: "main", hasCopy: false, mainBranch: "beta" })
  })

  it("a chat that works in the project folder or in the repo folder has no copy of its own", () => {
    expect(hasOwnCopy({ projectPath: root, repoRoot: code, worktreePath: root })).toBe(false)
    expect(hasOwnCopy({ projectPath: root, repoRoot: code, worktreePath: code })).toBe(false)
    expect(hasOwnCopy({ projectPath: root, repoRoot: code, worktreePath: copy })).toBe(true)
  })

  it("«В сайт» works: the chat copy is merged into the repository's branch", async () => {
    writeFileSync(join(copy, "b.txt"), "b\n")
    const target = { chatId: "c1", projectPath: root, repoRoot: code, worktreePath: copy }
    const store = memoryVersionStore()
    forgetMainFacts()
    const info = await inspectVersion(target, store)
    expect(info.state).toBe("version")
    expect(info.mainBranch).toBe("beta")
    const result = await acceptVersion(target, store)
    expect(result.ok).toBe(true)
    expect(existsSync(join(code, "b.txt"))).toBe(true)
    expect(readFileSync(join(code, "b.txt"), "utf8")).toBe("b\n")
    expect(git(code, "log", "--format=%s", "-1")).toMatch(/Accept/)
  })
})
