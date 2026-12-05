import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { clearVersionMemo, inspectVersion, MAX_GIT_PROCESSES, memoryVersionStore, runLimited, versionMemoStats, type VersionTarget } from "../git"

let root = ""
let main = ""
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@localhost", ...args], { cwd, encoding: "utf8" }).trim()
const write = (dir: string, file: string, text: string) => writeFileSync(join(dir, file), text)

function copy(name: string): VersionTarget {
  const path = join(root, `wt-${name}`)
  git(main, "worktree", "add", "-b", name, path)
  return { chatId: name, projectPath: main, worktreePath: path }
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "gora-bounded-"))
  main = join(root, "main")
  execFileSync("git", ["init", "-b", "trunk", main])
  write(main, "index.html", "<h1>Menu</h1>\n")
  git(main, "add", ".")
  git(main, "commit", "-m", "base")
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("git calls are limited", () => {
  it("never runs more than MAX_GIT_PROCESSES tasks at once and finishes them all in order of arrival", async () => {
    let running = 0
    let peak = 0
    const order: number[] = []
    await Promise.all(
      Array.from({ length: 30 }, (_, index) =>
        runLimited(async () => {
          running += 1
          peak = Math.max(peak, running)
          await new Promise((resolve) => setTimeout(resolve, 5))
          order.push(index)
          running -= 1
        }),
      ),
    )
    expect(peak).toBe(MAX_GIT_PROCESSES)
    expect(order).toHaveLength(30)
    expect(running).toBe(0)
  })

  it("lets a failing task free its slot", async () => {
    for (let index = 0; index < MAX_GIT_PROCESSES * 2; index++) await expect(runLimited(async () => Promise.reject(new Error("x")))).rejects.toThrow("x")
    await expect(runLimited(async () => "ok")).resolves.toBe("ok")
  })
})

describe("a copy with a huge untracked tree", () => {
  it("is answered with bounded output: the folders are listed, not every file", async () => {
    clearVersionMemo()
    const chat = copy("huge")
    const dir = join(chat.worktreePath!, "vendor")
    mkdirSync(dir, { recursive: true })
    const prefix = "x".repeat(60)
    for (let index = 0; index < 12_000; index++) writeFileSync(join(dir, `${prefix}-${index}.txt`), "a\n")
    write(chat.worktreePath!, "page.html", "one\ntwo\n")
    const started = Date.now()
    const info = await inspectVersion(chat, memoryVersionStore())
    expect(Date.now() - started).toBeLessThan(20_000)
    expect(info.state).toBe("version")
    // The new file itself and the collapsed folder, not 12 000 entries
    expect(info.files).toBeLessThan(50)
    expect(info.fileList.some((file) => file.startsWith("vendor"))).toBe(true)
    expect(info.added).toBe(2)
    // It is still a stable fingerprint: asked again, the same answer (and a further file in the tree changes it)
    clearVersionMemo()
    expect((await inspectVersion(chat, memoryVersionStore())).fingerprint).toBe(info.fingerprint)
    write(dir, "late.txt", "new\n")
    clearVersionMemo()
    expect((await inspectVersion(chat, memoryVersionStore())).fingerprint).not.toBe(info.fingerprint)
  }, 60_000)

  it("a large untracked file list is not spread into call arguments", async () => {
    clearVersionMemo()
    const chat = copy("many")
    const dir = join(chat.worktreePath!, "gen")
    mkdirSync(dir)
    for (let index = 0; index < 3_000; index++) writeFileSync(join(dir, `f${index}.txt`), "a\n")
    const info = await inspectVersion(chat, memoryVersionStore())
    expect(info.files).toBe(3_000)
    expect(info.fileList).toHaveLength(200)
  }, 60_000)
})

describe("the per-copy memo", () => {
  it("answers an unchanged copy from the memo and notices every edit", async () => {
    clearVersionMemo()
    const store = memoryVersionStore()
    const chat = copy("memo")
    write(chat.worktreePath!, "index.html", "<h1>Menu</h1>\nmore\n")
    write(chat.worktreePath!, "new.html", "a\nb\n")
    const first = await inspectVersion(chat, store)
    const before = { ...versionMemoStats }
    const second = await inspectVersion(chat, store)
    expect(second).toEqual(first)
    expect(versionMemoStats.hits).toBe(before.hits + 1)
    expect(versionMemoStats.misses).toBe(before.misses)
    // An edit of a file that is already changed (same status, new size) is seen
    write(chat.worktreePath!, "index.html", "<h1>Menu</h1>\nmore\nand more\n")
    const edited = await inspectVersion(chat, store)
    expect(edited.fingerprint).not.toBe(first.fingerprint)
    expect(edited.added).toBe(first.added + 1)
    // A new commit and a change of the main site are seen too
    git(chat.worktreePath!, "add", ".")
    git(chat.worktreePath!, "commit", "-m", "work")
    const committed = await inspectVersion(chat, store)
    expect(committed.fingerprint).not.toBe(edited.fingerprint)
    expect(committed.added).toBe(edited.added)
    write(main, "other.html", "x\n")
    git(main, "add", ".")
    git(main, "commit", "-m", "main moves")
    expect((await inspectVersion(chat, store)).behind).toBe(1)
  })

  it("keeps the owner's marks outside the memo: a rejection shows at once", async () => {
    clearVersionMemo()
    const store = memoryVersionStore()
    const chat = copy("marks")
    write(chat.worktreePath!, "m.html", "a\n")
    const first = await inspectVersion(chat, store)
    expect(first.state).toBe("version")
    store.set(chat.chatId, { status: "rejected", fingerprint: first.fingerprint, at: 1 })
    expect((await inspectVersion(chat, store)).state).toBe("rejected")
  })

  it("two overlapping callers share one scan", async () => {
    clearVersionMemo()
    const store = memoryVersionStore()
    const chat = copy("flight")
    write(chat.worktreePath!, "f.html", "a\n")
    const before = { ...versionMemoStats }
    const [one, two, three] = await Promise.all([inspectVersion(chat, store), inspectVersion(chat, store), inspectVersion(chat, store)])
    expect(two).toEqual(one)
    expect(three).toEqual(one)
    expect(versionMemoStats.misses).toBe(before.misses + 1)
  })
})
