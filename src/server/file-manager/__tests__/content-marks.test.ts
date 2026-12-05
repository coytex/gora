import Database from "better-sqlite3"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { migrateDatabase } from "../../../main/lib/db/migrate"
import { createContentSearch } from "../content-search"
import { createFileManager, type FileManager } from "../core"
import { createFileMarks } from "../marks"

let base: string
let files: string
let fm: FileManager
const lib = (...parts: string[]) => join(files, "library", ...parts)

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "gora-fm-content-"))
  files = join(base, "files")
  await mkdir(join(files, "library", "Заметки"), { recursive: true })
  await mkdir(join(files, "library", "node_modules", "pkg"), { recursive: true })
  await mkdir(join(files, "library", "secrets"), { recursive: true })
  fm = createFileManager({ filesRoot: files, roots: [{ id: "library", label: "Библиотека" }] })
  await writeFile(lib("Заметки", "план.md"), "# План\nКупить МОЛОКО и хлеб\nпозвонить\n")
  await writeFile(lib("Заметки", "другое.txt"), "ничего интересного\n")
  await writeFile(lib("node_modules", "pkg", "index.js"), "молоко в зависимостях")
  await writeFile(lib("secrets", "token.txt"), "молоко секрет")
  await writeFile(lib("ключ.key"), "молоко ключ")
  await writeFile(lib(".скрытое.md"), "молоко скрыто")
  await writeFile(lib("bin.dat"), Buffer.concat([Buffer.from("молоко"), Buffer.from([0, 1, 2, 0])]))
  await writeFile(join(base, "outside.txt"), "молоко снаружи")
  await symlink(join(base, "outside.txt"), lib("link.txt"))
})
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

describe("content search", () => {
  it("finds text case-insensitively with grep, never in links, caches, reserved names, binaries or hidden files", async () => {
    const search = createContentSearch(fm, { ignoredDirectoryNames: ["node_modules"], tools: [{ tool: "grep", bin: "/usr/bin/grep" }, { tool: "grep", bin: "/bin/grep" }] })
    const result = await search({ query: "молоко" })
    expect(result.tool).toBe("grep")
    expect(result.files).toEqual([{ path: "library/Заметки/план.md", name: "план.md", matches: [{ line: 2, text: "Купить МОЛОКО и хлеб" }] }])
    expect(result.truncated).toBe(false)
    expect((await search({ query: "молоко", caseSensitive: true })).files).toEqual([])
    expect((await search({ query: "молоко", showHidden: true })).files.map((f) => f.path).sort()).toEqual(["library/.скрытое.md", "library/Заметки/план.md"])
    expect((await search({ query: "позвонить", path: "library/Заметки" })).files.map((f) => f.path)).toEqual(["library/Заметки/план.md"])
    // Shell metacharacters are plain text to an argv-started grep.
    expect((await search({ query: "$(touch pwned); -rf" })).files).toEqual([])
    await expect(search({ query: "a\nb" })).rejects.toMatchObject({ code: "INVALID_NAME" })
    await expect(search({ query: "x" })).rejects.toMatchObject({ code: "INVALID_NAME" })
    await expect(search({ query: "молоко", path: "library/../.." })).rejects.toMatchObject({ code: "OUTSIDE_ROOT" })
  })

  it("says so when no search tool exists", async () => {
    const search = createContentSearch(fm, { tools: [{ tool: "rg", bin: join(base, "missing-rg") }] })
    await expect(search({ query: "молоко" })).rejects.toMatchObject({ code: "NOT_FOUND", message: "Поиск по содержимому недоступен на сервере" })
  })
})

describe("starred and recent", () => {
  it("stores marks in the migrated tables and follows moves and trash", () => {
    const db = new Database(":memory:")
    migrateDatabase(db)
    const marks = createFileMarks(() => db)
    marks.star(["library/Фото", "library/Фото/лето/a.jpg", "/library/c.md/"])
    marks.star(["library/c.md"])
    expect(marks.starred().map((m) => m.path).sort()).toEqual(["library/c.md", "library/Фото", "library/Фото/лето/a.jpg"])
    for (let i = 0; i < 205; i++) marks.recordRecent(`library/f${i}.txt`, 1000 + i)
    marks.recordRecent("library/Фото/лето/a.jpg", 5000)
    const recent = marks.recent(300)
    expect(recent).toHaveLength(200)
    expect(recent[0]).toEqual({ path: "library/Фото/лето/a.jpg", openedAt: 5000 })
    marks.relocate("library/Фото", "workspaces/Альбом")
    expect(marks.starredSet()).toEqual(new Set(["library/c.md", "workspaces/Альбом", "workspaces/Альбом/лето/a.jpg"]))
    expect(marks.recent(1)[0]!.path).toBe("workspaces/Альбом/лето/a.jpg")
    // A sibling with the same prefix is not moved.
    marks.star(["workspaces/Альбомы"])
    marks.relocate("workspaces/Альбом", null)
    expect(marks.starredSet()).toEqual(new Set(["library/c.md", "workspaces/Альбомы"]))
    marks.unstar(["library/c.md"])
    marks.forgetRecent(["library/f204.txt"])
    expect(marks.starredSet()).toEqual(new Set(["workspaces/Альбомы"]))
    expect(marks.recent(1)[0]!.path).toBe("library/f203.txt")
    db.close()
  })
})
