import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { commitInMain, containedVersions } from "../git"

/**
 * A chain of tasks: A, then B built on A, then C built on B (C holds everything); D on its own from main.
 * The folding must leave one card for the chain and one for D.
 */
describe("containedVersions: one card for a chain of tasks", () => {
  const repo = mkdtempSync(join(tmpdir(), "gora-fold-"))
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" }).trim()
  const commit = (file: string) => {
    writeFileSync(join(repo, file), file)
    git("add", file)
    git("commit", "-q", "-m", file)
    return git("rev-parse", "HEAD")
  }
  let main = ""
  let a = ""
  let b = ""
  let c = ""
  let d = ""

  beforeAll(() => {
    git("init", "-q", "-b", "main")
    main = commit("base")
    git("checkout", "-q", "-b", "chain")
    a = commit("a")
    b = commit("b")
    c = commit("c")
    git("checkout", "-q", "main")
    git("checkout", "-q", "-b", "other")
    d = commit("d")
    git("checkout", "-q", "main")
  })
  afterAll(() => rmSync(repo, { recursive: true, force: true }))

  it("earlier tasks fold into the last one; an unrelated task stays on its own", async () => {
    const into = await containedVersions(repo, [
      { chatId: "A", head: a, clean: true, createdAt: 1 },
      { chatId: "B", head: b, clean: true, createdAt: 2 },
      { chatId: "C", head: c, clean: true, createdAt: 3 },
      { chatId: "D", head: d, clean: true, createdAt: 4 },
    ])
    expect(Object.fromEntries(into)).toEqual({ A: "C", B: "C" })
  })

  it("a copy with uncommitted work never folds: its own changes are not in the other version", async () => {
    const into = await containedVersions(repo, [
      { chatId: "A", head: a, clean: false, createdAt: 1 },
      { chatId: "C", head: c, clean: true, createdAt: 3 },
    ])
    expect(into.size).toBe(0)
  })

  it("two copies at one commit: the one with work on top holds the other, else the newest", async () => {
    const dirtyHolds = await containedVersions(repo, [
      { chatId: "old", head: c, clean: false, createdAt: 1 },
      { chatId: "new", head: c, clean: true, createdAt: 2 },
    ])
    expect(Object.fromEntries(dirtyHolds)).toEqual({ new: "old" })
    const newestHolds = await containedVersions(repo, [
      { chatId: "old", head: c, clean: true, createdAt: 1 },
      { chatId: "new", head: c, clean: true, createdAt: 2 },
    ])
    expect(Object.fromEntries(newestHolds)).toEqual({ old: "new" })
  })

  it("commits git does not know fold nothing", async () => {
    const into = await containedVersions(repo, [
      { chatId: "A", head: a, clean: true, createdAt: 1 },
      { chatId: "X", head: "f".repeat(40), clean: true, createdAt: 2 },
    ])
    expect(into.size).toBe(0)
  })

  it("commitInMain: work merged into the main site counts as in it", async () => {
    expect(await commitInMain(repo, a, main)).toBe(false)
    git("merge", "-q", "--no-edit", "chain")
    const merged = git("rev-parse", "HEAD")
    expect(await commitInMain(repo, a, merged)).toBe(true)
    expect(await commitInMain(repo, d, merged)).toBe(false)
    expect(await commitInMain(repo, a, null)).toBe(false)
  })
})
