import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { acceptVersion, hasOwnCopy, inspectVersion, memoryVersionStore, rejectVersion, reopenVersion, type VersionTarget } from "../git"

let root = ""
let main = ""
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@localhost", ...args], { cwd, encoding: "utf8" }).trim()

function copy(name: string): VersionTarget {
  const path = join(root, `wt-${name}`)
  git(main, "worktree", "add", "-b", name, path)
  return { chatId: name, projectPath: main, worktreePath: path }
}
const write = (dir: string, file: string, text: string) => writeFileSync(join(dir, file), text)
const commit = (dir: string, message: string) => {
  git(dir, "add", ".")
  git(dir, "commit", "-m", message)
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "gora-version-"))
  main = join(root, "main")
  execFileSync("git", ["init", "-b", "trunk", main])
  write(main, "index.html", "<h1>Menu</h1>\nHours\n")
  write(main, "style.css", "body {}\n")
  commit(main, "base")
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe("what a chat's own copy changed", () => {
  it("is the main site for a chat without a copy of its own", async () => {
    const store = memoryVersionStore()
    for (const worktreePath of [null, main, join(root, "missing")]) {
      expect(hasOwnCopy({ projectPath: main, worktreePath })).toBe(false)
      const info = await inspectVersion({ chatId: "c", projectPath: main, worktreePath }, store)
      expect(info).toMatchObject({ state: "main", hasCopy: false, added: 0, removed: 0, behind: 0, mainBranch: "trunk" })
    }
  })

  it("counts committed, uncommitted and new files together, never Gora's own folder, and its fingerprint follows every edit", async () => {
    const store = memoryVersionStore()
    const chat = copy("count")
    expect((await inspectVersion(chat, store)).state).toBe("unchanged")
    write(chat.worktreePath!, "index.html", "<h1>Menu</h1>\nHours\nAbout us\nContacts\n")
    commit(chat.worktreePath!, "about")
    write(chat.worktreePath!, "style.css", "body { color: red }\n")
    write(chat.worktreePath!, "contacts.html", "a\nb\nc\n")
    mkdirSync(join(chat.worktreePath!, ".gora"))
    write(chat.worktreePath!, ".gora/preview.json", "{}\n")
    const first = await inspectVersion(chat, store)
    expect(first).toMatchObject({ state: "version", hasCopy: true, added: 2 + 1 + 3, removed: 1, files: 3, behind: 0 })
    expect((await inspectVersion(chat, store)).fingerprint).toBe(first.fingerprint)
    write(chat.worktreePath!, "style.css", "body { color: blue }\n")
    expect((await inspectVersion(chat, store)).fingerprint).not.toBe(first.fingerprint)
  })
})

describe("«Принять в сайт»", () => {
  it("merges the chat's work (saving its loose files first) into the main branch, locally, and puts the copy in step with it", async () => {
    const store = memoryVersionStore()
    const chat = copy("accept")
    write(chat.worktreePath!, "about.html", "About\n")
    commit(chat.worktreePath!, "about")
    write(chat.worktreePath!, "contacts.html", "Contacts\n")
    const result = await acceptVersion(chat, store)
    expect(result).toMatchObject({ ok: true })
    expect(readFileSync(join(main, "about.html"), "utf8")).toBe("About\n")
    expect(readFileSync(join(main, "contacts.html"), "utf8")).toBe("Contacts\n")
    expect(git(main, "status", "--porcelain")).toBe("")
    expect(git(main, "rev-parse", "--abbrev-ref", "HEAD")).toBe("trunk")
    expect(git(main, "log", "-1", "--format=%P").split(" ")).toHaveLength(2)
    expect(git(chat.worktreePath!, "rev-parse", "HEAD")).toBe(git(main, "rev-parse", "HEAD"))
    expect(await inspectVersion(chat, store)).toMatchObject({ state: "accepted", files: 0, behind: 0 })
    // A new change after the acceptance is a version again.
    write(chat.worktreePath!, "more.html", "More\n")
    expect((await inspectVersion(chat, store)).state).toBe("version")
  })

  it("makes the other chat's version show that it is behind the main site", async () => {
    const store = memoryVersionStore()
    const first = copy("first")
    const second = copy("second")
    write(first.worktreePath!, "book.html", "Reserve a loaf\n")
    write(second.worktreePath!, "hero.html", "Warm\n")
    expect((await inspectVersion(second, store)).behind).toBe(0)
    expect(await acceptVersion(first, store)).toMatchObject({ ok: true })
    const after = await inspectVersion(second, store)
    expect(after.state).toBe("version")
    expect(after.behind).toBeGreaterThan(0)
    // Accepting the second one is still a clean merge (different files).
    expect(await acceptVersion(second, store)).toMatchObject({ ok: true })
    expect(existsSync(join(main, "book.html")) && existsSync(join(main, "hero.html"))).toBe(true)
  })

  it("aborts a conflicting merge cleanly and names the files", async () => {
    const store = memoryVersionStore()
    const chat = copy("conflict")
    write(chat.worktreePath!, "style.css", "body { color: green }\n")
    commit(chat.worktreePath!, "green")
    write(main, "style.css", "body { color: black }\n")
    commit(main, "black")
    const head = git(main, "rev-parse", "HEAD")
    const result = await acceptVersion(chat, store)
    expect(result).toEqual({ ok: false, code: "conflict", conflicts: ["style.css"] })
    expect(git(main, "rev-parse", "HEAD")).toBe(head)
    expect(git(main, "status", "--porcelain")).toBe("")
    expect(existsSync(join(main, ".git", "MERGE_HEAD"))).toBe(false)
    expect(readFileSync(join(main, "style.css"), "utf8")).toBe("body { color: black }\n")
    expect((await inspectVersion(chat, store))).toMatchObject({ state: "version", behind: 1 })
  })

  it("does not touch a main folder with unsaved changes, and says there is nothing to take when there is nothing", async () => {
    const store = memoryVersionStore()
    const chat = copy("dirty")
    expect(await acceptVersion(chat, store)).toEqual({ ok: false, code: "nothing" })
    write(chat.worktreePath!, "x.html", "x\n")
    write(main, "index.html", "unsaved edit\n")
    expect(await acceptVersion(chat, store)).toEqual({ ok: false, code: "main-dirty" })
    expect(existsSync(join(main, "x.html"))).toBe(false)
    git(main, "checkout", "--", "index.html")
    expect(await acceptVersion({ ...chat, worktreePath: null }, store)).toEqual({ ok: false, code: "no-copy" })
  })
})

describe("files the preview's install step leaves behind", () => {
  it("are not counted, do not block an accept and are not committed", async () => {
    const store = memoryVersionStore()
    const chat = copy("lock")
    write(chat.worktreePath!, "index.html", "<h1>Menu</h1>\nHours\nLock page\n")
    write(chat.worktreePath!, "package-lock.json", "{}\n{}\n{}\n")
    write(main, "package-lock.json", "{}\n")
    expect(await inspectVersion(chat, store)).toMatchObject({ added: 1, removed: 0, files: 1 })
    const result = await acceptVersion(chat, store)
    expect(result.ok).toBe(true)
    expect(git(chat.worktreePath!, "ls-files", "package-lock.json")).toBe("")
    rmSync(join(main, "package-lock.json"))
  })
})

describe("«Отклонить»", () => {
  it("only marks this state of the changes: the files stay, and a new edit reopens the version", async () => {
    const store = memoryVersionStore()
    const chat = copy("reject")
    write(chat.worktreePath!, "idea.html", "idea\n")
    const rejected = await rejectVersion(chat, store)
    expect(rejected.state).toBe("rejected")
    expect(readFileSync(join(chat.worktreePath!, "idea.html"), "utf8")).toBe("idea\n")
    expect(git(chat.worktreePath!, "rev-parse", "--abbrev-ref", "HEAD")).toBe("reject")
    expect((await inspectVersion(chat, store)).state).toBe("rejected")
    write(chat.worktreePath!, "idea2.html", "again\n")
    expect((await inspectVersion(chat, store)).state).toBe("version")
    await rejectVersion(chat, store)
    expect((await reopenVersion(chat, store)).state).toBe("version")
  })
})
